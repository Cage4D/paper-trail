// Juror key mode (VITE_JUROR_KEY_MODE): the juror plays Examiner 2 with a role key made in their own
// browser. These are the steps that key takes, as plain functions over @paper-trail/core, so the
// web worker (workers/crypto.worker.ts), the tests and scripts/juror-e2e.ts all run the same code.
// The secret key stays with the caller (the worker); only public facts and signed bytes leave.
// No browser globals and no import.meta.env here: everything comes in through `env`.
import { createPublicClient, getAddress, http, parseAbi, type Hex } from 'viem';
import type * as Core from '@paper-trail/core';

type CoreModule = typeof Core;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface JurorEnv {
  api: string; // Paper Trail API base URL
  evmRpc: string;
  rest: string;
  contract: Hex;
  chainId: number;
  /** ML-KEM key lookups for resolveGroupRecipients (browsers: core.kemFetchViaEvmRpc, as REST has no CORS) */
  kemFetch?: FetchLike;
  fetch?: FetchLike;
}

/** An API error as the API sent it (catalog code + copy), or a client-side failure. */
export class JurorApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly params: Record<string, string | number> = {},
  ) {
    super(message);
    this.name = 'JurorApiError';
  }
}

async function call<T>(env: JurorEnv, path: string, opts: { method?: 'GET' | 'POST'; body?: unknown; token?: string } = {}): Promise<T> {
  const f = env.fetch ?? fetch;
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let res: Response;
  try {
    res = await f(`${env.api}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  } catch {
    throw new JurorApiError('NETWORK', "Can't reach the Paper Trail API right now. Try again in a minute.");
  }
  const json = (await res.json().catch(() => null)) as { error?: { code: string; message: string; params?: Record<string, string | number> } } | null;
  if (!res.ok) throw new JurorApiError(json?.error?.code ?? 'INTERNAL', json?.error?.message ?? 'Something went wrong on our side. Try again.', res.status, json?.error?.params ?? {});
  return json as T;
}

/** Sign In With QoreChain, signed by the juror's role key (classical + ML-DSA-87). Returns the bearer token. */
export async function signInWithKey(core: CoreModule, env: JurorEnv, key: Core.RoleKey): Promise<string> {
  const { message } = await call<{ message: string }>(env, '/auth/siwq/challenge', { method: 'POST', body: { address: key.address } });
  const r = await call<{ token: string }>(env, '/auth/siwq/verify', { method: 'POST', body: { message, signature: core.signSignIn(key, message) } });
  return r.token;
}

/** The signer's current action nonce, read from the PaperTrail contract on chain (not from the API). */
export async function readNonce(env: JurorEnv, signer: Hex): Promise<bigint> {
  const client = createPublicClient({ transport: http(env.evmRpc) });
  return client.readContract({ address: getAddress(env.contract), abi: parseAbi(['function nonces(address) view returns (uint256)']), functionName: 'nonces', args: [getAddress(signer)] });
}

export type JurorReleaseResult =
  | { beat: 3; ok: true; centre: 'A' | 'B'; count: number; released: boolean; txHash: Hex; explorer: string; signer: { address: string; roleAddress: string }; signedIn: 'browser'; relayedOnly: true }
  | { beat: 2; ok: false; refusedByContract: true; error: { code: 'TOO_EARLY'; message: string }; note: string };

export interface JurorReleaseOutcome {
  result: JurorReleaseResult;
  /** what the browser checked and signed (public facts only) */
  proof: { signer: string; signerEvm: Hex; epoch: number; invigilators: number; blobHash: Hex; digest: Hex; nonce: string; signatureBytes: number };
}

/**
 * Release as Examiner 2 from the juror's key:
 *  1. fetch the share sealed to this key (signed-in session),
 *  2. get the centre's current invigilators and verify them against the chain
 *     (resolveGroupRecipients: board-signed membersHash, current epoch, each card vs on-chain keys),
 *  3. open the share and re-seal it to exactly those invigilators (prepareRelease),
 *  4. build PaperTrail.release with the on-chain nonce and sign its digest with ML-DSA-87,
 *  5. post the signed call to the relay-only endpoint, which submits it unchanged.
 */
export async function jurorRelease(
  core: CoreModule,
  env: JurorEnv,
  key: Core.RoleKey,
  a: { demoId: string; examId: Hex; centreId: Hex; token: string; centre?: 'A' | 'B' },
): Promise<JurorReleaseOutcome> {
  const base = `/exams/${a.examId}/centres/${a.centreId}`;
  const share = await call<{ examinerIndex: number; sealedToExaminer: string; released: boolean }>(env, `${base}/my-share`, { token: a.token });
  if (share.released) throw new JurorApiError('ALREADY_RELEASED', "You've already released this centre's paper.", 409);
  const g = await call<{ board: string; groupChainId: string; epoch: number; epochTx: string; members: Core.GroupMember[] }>(env, `${base}/invigilators`);
  const invigilators = await core.resolveGroupRecipients({
    evmRpc: env.evmRpc, rest: env.rest, contract: env.contract, board: g.board, groupChainId: g.groupChainId, epoch: g.epoch, epochTx: g.epochTx, members: g.members, fetch: env.kemFetch,
  });
  const r = core.prepareRelease({ shareEnvelope: core.fromB64url(share.sealedToExaminer), examinerKeys: key.seal, examinerIndex: share.examinerIndex, examId: a.examId, centreId: a.centreId, epoch: g.epoch, invigilators });
  const nonce = await readNonce(env, key.evm);
  const built = core.buildAction(core.Action.Release, { examId: a.examId, centreId: a.centreId, blobHash: r.blobHash, examiner: key.evm, epoch: BigInt(g.epoch) }, { chainId: env.chainId, contract: env.contract, signer: key.evm, nonce });
  const sig = core.signAction(key.pq.secretKey, built.digest);
  const result = await call<JurorReleaseResult>(env, `/demo/${a.demoId}/juror/release`, {
    method: 'POST',
    token: a.token,
    body: { centre: a.centre ?? 'A', releasedBlob: core.b64url(r.blob), blobHash: r.blobHash, epoch: g.epoch, signature: core.toHex(sig) },
  });
  return { result, proof: { signer: key.address, signerEvm: key.evm, epoch: g.epoch, invigilators: invigilators.length, blobHash: r.blobHash, digest: built.digest, nonce: nonce.toString(), signatureBytes: sig.length } };
}

/** The juror's public recipient card for /demo/start (verified there against the chain). */
export function jurorExaminer2(core: CoreModule, key: Core.RoleKey) {
  return { address: key.address, recipientCard: core.recipientCardFor(key) as unknown as Record<string, unknown> };
}
