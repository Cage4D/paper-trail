// @vitest-environment node
// (QoreSeal checks `instanceof Uint8Array`, which jsdom's separate realm breaks; no DOM is needed here)
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as core from '@paper-trail/core';
import { JurorApiError, jurorExaminer2, jurorRelease, signInWithKey, type JurorEnv } from '../src/lib/jurorFlow';

const CONTRACT = '0xbe6b208Bc8990a68740053Dad68624914812cf8F' as const;
const env: JurorEnv = { api: 'https://api.test', evmRpc: 'https://evm.test', rest: 'https://rest.test', contract: CONTRACT, chainId: 9800 };
const juror = core.createRoleKey();
const ex1 = core.createRoleKey();
const ex3 = core.createRoleKey();
const board = core.createRoleKey();
const inv = core.createRoleKey();
const examId = ('0x' + '1'.repeat(64)) as `0x${string}`;
const centreId = ('0x' + '2'.repeat(64)) as `0x${string}`;
const part = (k: core.RoleKey) => ({ address: k.evm, recipient: k.recipient });
const NONCE = 7n;

afterEach(() => vi.restoreAllMocks());

/** API + EVM RPC stand-in. Records what the browser sent. */
function mockNetwork(opts: { releaseResponse?: (body: Record<string, unknown>) => [number, unknown]; shareReleased?: boolean } = {}) {
  const sent: { url: string; body?: Record<string, unknown>; auth?: string }[] = [];
  let challenge = '';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    sent.push({ url, body, auth });
    const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.replace(/\/$/, "") === env.evmRpc) {
      // viem readContract → eth_call nonces(address): answer NONCE as a uint256
      const reqs = Array.isArray(body) ? body : [body];
      const out = reqs.map((r: { id: number; method: string }) => ({ jsonrpc: '2.0', id: r.id, result: r.method === 'eth_call' ? '0x' + NONCE.toString(16).padStart(64, '0') : '0x2648' }));
      return json(200, Array.isArray(body) ? out : out[0]);
    }
    const path = url.replace(env.api, '');
    if (path === '/auth/siwq/challenge') {
      challenge = core.createSignIn({ domain: 'api.test', uri: 'https://api.test', address: body.address, nonce: 'abcdef0123456789' });
      return json(200, { message: challenge });
    }
    if (path === '/auth/siwq/verify') {
      const ok = core.verifySignIn({ message: body.message, signature: body.signature, domain: 'api.test', nonce: 'abcdef0123456789', pqPublicKey: juror.pq.publicKey });
      return ok ? json(200, { token: 'tok-1' }) : json(401, { error: { code: 'BAD_SIGNATURE', message: 'no' } });
    }
    if (path.endsWith('/my-share')) return json(200, { examinerIndex: 1, sealedToExaminer: core.b64url(shares[1]), released: !!opts.shareReleased });
    if (path.endsWith('/invigilators')) return json(200, { board: board.evm, groupChainId: '0x' + '3'.repeat(64), epoch: 2, epochTx: '0x' + '4'.repeat(64), members: [{ address: inv.evm.toLowerCase(), roleAddress: inv.address, card: core.recipientCardFor(inv) }] });
    if (path === '/demo/d1/juror/release') {
      const [status, res] = opts.releaseResponse?.(body) ?? [200, { beat: 3, ok: true, centre: 'A', count: 2, released: true, txHash: '0x' + '5'.repeat(64), explorer: 'x', signer: { address: juror.evm, roleAddress: juror.address }, signedIn: 'browser', relayedOnly: true }];
      return json(status, res);
    }
    return json(404, { error: { code: 'NOT_FOUND', message: "That doesn't exist." } });
  });
  return sent;
}

let shares: Uint8Array[] = [];
beforeAll(async () => {
  const s = await core.setExam({ paperMarkdown: core.SAMPLE_PAPER, examId, examiners: [part(ex1), part(juror), part(ex3)], board: part(board), centreIds: [centreId] });
  shares = s.centres[0].shares;
});

/** core with the chain check of the invigilator team stubbed (it reads receipts from a real RPC). */
function coreWithChainCheck(seen: Parameters<typeof core.resolveGroupRecipients>[0][]) {
  return { ...core, resolveGroupRecipients: async (a: Parameters<typeof core.resolveGroupRecipients>[0]) => (seen.push(a), [inv.recipient]) } as unknown as typeof core;
}

describe('juror key mode: what the browser does with its own key', () => {
  it('signs in with SIWQ using the juror key (classical + ML-DSA-87)', async () => {
    mockNetwork();
    expect(await signInWithKey(core, env, juror)).toBe('tok-1');
  });

  it('opens its share, re-seals it to the chain-verified invigilators, signs Release with ML-DSA-87 and posts it to the relay-only endpoint', async () => {
    const sent = mockNetwork();
    const seen: Parameters<typeof core.resolveGroupRecipients>[0][] = [];
    const out = await jurorRelease(coreWithChainCheck(seen), env, juror, { demoId: 'd1', examId, centreId, token: 'tok-1' });
    expect(out.result).toMatchObject({ ok: true, released: true, signedIn: 'browser', relayedOnly: true });

    // the invigilator team was checked against the chain, for the epoch and tx the API named
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ evmRpc: env.evmRpc, contract: CONTRACT, board: board.evm, epoch: 2, epochTx: '0x' + '4'.repeat(64) });

    const post = sent.find((x) => x.url.endsWith('/demo/d1/juror/release'))!;
    expect(post.auth).toBe('Bearer tok-1');
    const body = post.body as { centre: string; releasedBlob: string; blobHash: `0x${string}`; epoch: number; signature: `0x${string}` };
    expect(body.centre).toBe('A');
    expect(body.epoch).toBe(2);
    const blob = core.fromB64url(body.releasedBlob);
    expect(core.sha3Hex(blob)).toBe(body.blobHash);
    expect(core.releaseRecipientsMatch(blob, [inv.recipient])).toBe(true); // sealed to exactly the invigilator
    // the signature is over PaperTrail's Release digest with the on-chain nonce (ML-DSA-87 here is deterministic)
    const digest = core.buildAction(core.Action.Release, { examId, centreId, blobHash: body.blobHash, examiner: juror.evm, epoch: 2n }, { chainId: 9800, contract: CONTRACT, signer: juror.evm, nonce: NONCE }).digest;
    expect(body.signature).toBe(core.toHex(core.signAction(juror.pq.secretKey, digest)));
    expect(out.proof).toMatchObject({ signer: juror.address, epoch: 2, invigilators: 1, digest, nonce: '7', signatureBytes: 4627 });
    // nothing secret leaves: no mnemonic or secret key in any request
    const wire = JSON.stringify(sent);
    expect(wire).not.toContain(juror.mnemonic.split(' ')[0] + ' ' + juror.mnemonic.split(' ')[1]);
    expect(wire).not.toContain(core.toHex(juror.pq.secretKey).slice(2, 66));
  });

  it("passes the API's answers through: TOO_EARLY as the beat-2 shape, errors as JurorApiError", async () => {
    mockNetwork({ releaseResponse: () => [200, { beat: 2, ok: false, refusedByContract: true, error: { code: 'TOO_EARLY', message: 'still sealed' }, note: 'n' }] });
    const early = await jurorRelease(coreWithChainCheck([]), env, juror, { demoId: 'd1', examId, centreId, token: 't' });
    expect(early.result).toMatchObject({ ok: false, error: { code: 'TOO_EARLY' } });
    vi.restoreAllMocks();
    mockNetwork({ releaseResponse: () => [401, { error: { code: 'BAD_SIGNATURE', message: "That action wasn't signed by the right key." } }] });
    await expect(jurorRelease(coreWithChainCheck([]), env, juror, { demoId: 'd1', examId, centreId, token: 't' })).rejects.toMatchObject({ code: 'BAD_SIGNATURE', status: 401 });
  });

  it('a share already released is ALREADY_RELEASED before anything is signed', async () => {
    const sent = mockNetwork({ shareReleased: true });
    await expect(jurorRelease(coreWithChainCheck([]), env, juror, { demoId: 'd1', examId, centreId, token: 't' })).rejects.toBeInstanceOf(JurorApiError);
    expect(sent.some((x) => x.url.endsWith('/juror/release'))).toBe(false);
  });

  it("the start card is the key's signed recipient card (verifiable against its keys)", () => {
    const ex = jurorExaminer2(core, juror);
    expect(ex.address).toBe(juror.address);
    expect(() => core.checkRecipientCard(ex.recipientCard as never, { pqPublicKey: juror.pq.publicKey, mlkemPublicKey: juror.seal.mlkemPublicKey, address: juror.address })).not.toThrow();
  });
});
