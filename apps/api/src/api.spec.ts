/**
 * API tests against the local Postgres, with a fake ChainService. The fake keeps the real
 * crypto: pqcVerify checks genuine ML-DSA-87 signatures offline (QoreSign), keys come from real
 * role keys, and digests from @paper-trail/core. Only the EVM transport is faked.
 */
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getAddress, type Hex } from 'viem';
import { Action, b64url, buildAction, createRoleKey, createSignIn, examIdFor, signAction, signSignIn, toHex, type RoleKey } from '@paper-trail/core';
import { FakeChain } from './testing/fake-chain.js';
import { AppModule } from './app.module.js';
import { configureApp } from './app.factory.js';
import { ChainService } from './chain/chain.service.js';
import { PrismaService } from './prisma/prisma.service.js';
import { config, setConfigForTests } from './config.js';
import { CHUNK, CONFIRMATIONS, IndexerService, MAX_CHUNKS_PER_CALL } from './chain/indexer.service.js';
import { LOCK, LockService } from './common/lock.service.js';

const CONTRACT = getAddress(process.env.PAPERTRAIL_ADDRESS!);
const roles = { board: createRoleKey(), ex: [createRoleKey(), createRoleKey(), createRoleKey()], outsider: createRoleKey(), unregistered: createRoleKey() };

const hasDb = !!process.env.DATABASE_URL;
describe.runIf(hasDb)('API', () => {
  let app: INestApplication;
  let db: PrismaService;
  const chain = new FakeChain(CONTRACT);
  for (const k of [roles.board, ...roles.ex, roles.outsider]) chain.register(k);
  chain.examIdFn = examIdFor;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ChainService).useValue(chain).compile();
    app = mod.createNestApplication({ bodyParser: false, logger: false });
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    for (const t of ['relayJob', 'chainEvent', 'mark', 'script', 'scriptTicket', 'rateLimit', 'member', 'epochEnvelope', 'boardState', 'bindChallenge', 'identityMap', 'demo', 'shareBlob', 'centre', 'exam', 'authChallenge', 'user', 'indexerCursor'] as const) await (db[t] as { deleteMany: () => Promise<unknown> }).deleteMany();
  });
  afterAll(async () => app?.close());

  async function login(k: RoleKey): Promise<string> {
    const { body } = await http().post('/auth/siwq/challenge').send({ address: k.address }).expect(200);
    const sig = signSignIn(k, body.message);
    const res = await http().post('/auth/siwq/verify').send({ message: body.message, signature: sig }).expect(200);
    expect(res.headers['set-cookie']?.[0]).toMatch(/pt_session=.*HttpOnly/);
    return res.body.token as string;
  }

  describe('auth (SIWQ signed by the role key)', () => {
    it('challenge → sign → verify issues a session; the challenge is single-use', async () => {
      const { body } = await http().post('/auth/siwq/challenge').send({ address: roles.board.address }).expect(200);
      expect(body.message).toContain(`Chain ID: qorechain-diana`);
      const signature = signSignIn(roles.board, body.message);
      await http().post('/auth/siwq/verify').send({ message: body.message, signature }).expect(200);
      const again = await http().post('/auth/siwq/verify').send({ message: body.message, signature }).expect(401);
      expect(again.body.error.code).toBe('UNAUTHENTICATED');
    });
    it('a key that is not registered on chain gets KEY_NOT_REGISTERED', async () => {
      const { body } = await http().post('/auth/siwq/challenge').send({ address: roles.unregistered.address }).expect(200);
      const r = await http().post('/auth/siwq/verify').send({ message: body.message, signature: signSignIn(roles.unregistered, body.message) }).expect(412);
      expect(r.body.error).toEqual({ code: 'KEY_NOT_REGISTERED', message: "Your post-quantum keys aren't registered yet. Finish setup first." });
    });
    it('a signature by another key gets BAD_SIGNATURE; a forged message is refused', async () => {
      const { body } = await http().post('/auth/siwq/challenge').send({ address: roles.board.address }).expect(200);
      // QoreSign refuses to sign for an address the key does not control, so forge: corrupt the ML-DSA part
      const genuine = signSignIn(roles.board, body.message);
      const pq = Buffer.from(genuine.pq!.signature, 'base64');
      pq[100] ^= 1;
      const forgedSig = { ...genuine, pq: { ...genuine.pq!, signature: pq.toString('base64') } };
      expect((await http().post('/auth/siwq/verify').send({ message: body.message, signature: forgedSig })).body.error.code).toBe('BAD_SIGNATURE');
      const forged = createSignIn({ domain: config().APP_DOMAIN, uri: config().APP_URI, address: roles.board.address, nonce: 'deadbeef00112233' });
      expect((await http().post('/auth/siwq/verify').send({ message: forged, signature: signSignIn(roles.board, forged) })).status).toBe(401);
    });
  });

  describe('exams and the relayer', () => {
    const salt = toHex(new Uint8Array(32).fill(9));
    const startTime = Math.floor(Date.now() / 1000) + 3600;
    const examiners = roles.ex.map((k) => k.evm) as [Hex, Hex, Hex];
    const committeeBlob = b64url(new Uint8Array(200).fill(7));
    const master = toHex(new Uint8Array(32).fill(1));
    let token: string;
    let examId: string;

    function signed(signer: RoleKey, nonce: bigint, action: Action, fields: never) {
      const a = buildAction(action, fields, { chainId: 9800, contract: CONTRACT, signer: signer.evm, nonce });
      return toHex(signAction(signer.pq.secretKey, a.digest));
    }
    const committeeHash = async () => (await import('@paper-trail/core')).sha3Hex(new Uint8Array(200).fill(7));

    beforeAll(async () => {
      token = await login(roles.board);
    });

    it('needs a session and validates the body', async () => {
      expect((await http().post('/exams').send({})).status).toBe(401);
      const r = await http().post('/exams').set('authorization', `Bearer ${token}`).send({ title: 'x' }).expect(400);
      expect(r.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('a signature by the wrong key is refused before anything is sent (BAD_SIGNATURE), and the row is rolled back', async () => {
      const fields = { salt, board: roles.board.evm, examiners, startTime: BigInt(startTime), masterCommitment: master, committeeBundleHash: await committeeHash() };
      const bad = signed(roles.outsider, 0n, Action.CreateExam, fields as never);
      const r = await http().post('/exams').set('authorization', `Bearer ${token}`).send({ title: 'T', salt, startTime, examiners, masterCommitment: master, committeeBlob, signature: bad }).expect(401);
      expect(r.body.error.code).toBe('BAD_SIGNATURE');
      expect(chain.sent).toHaveLength(0);
      expect(await db.exam.count()).toBe(0);
    });

    it('createExam: verified, window reopened when low, sent; the exam is stored', async () => {
      chain.needsReopen = true;
      const fields = { salt, board: roles.board.evm, examiners, startTime: BigInt(startTime), masterCommitment: master, committeeBundleHash: await committeeHash() };
      const signature = signed(roles.board, 0n, Action.CreateExam, fields as never);
      const r = await http().post('/exams').set('authorization', `Bearer ${token}`).send({ title: 'Mock', salt, startTime, examiners, masterCommitment: master, committeeBlob, signature }).expect(201);
      expect(chain.opened).toBe(1);
      expect(r.body.windowReopened).toBe('WINDOWTX');
      expect(chain.sent[0].functionName).toBe('createExam');
      examId = r.body.examId;
      const view = await http().get(`/exams/${examId}`).expect(200);
      expect(view.body).toMatchObject({ title: 'Mock', board: roles.board.evm.toLowerCase(), status: 'CREATED' }); // ExamCreated indexed
      expect((await db.relayJob.findFirst({ where: { status: 'CONFIRMED' } }))?.action).toBe('CreateExam');
    });

    it('setCentre: board only; contract reverts map to catalog codes', async () => {
      const centreId = toHex(new Uint8Array(32).fill(0xc1));
      const commitment = toHex(new Uint8Array(32).fill(2));
      const cipher = new Uint8Array(500).fill(3);
      const { sha3Hex } = await import('@paper-trail/core');
      const fields = { examId, centreId, commitment, cipherHash: sha3Hex(cipher) };
      const body = (sig: Hex) => ({ name: 'Centre A', centreId, commitment, cipherBlob: b64url(cipher), shares: [b64url(new Uint8Array(40).fill(1)), b64url(new Uint8Array(40).fill(2)), b64url(new Uint8Array(40).fill(3))], signature: sig });
      const outsiderToken = await login(roles.outsider);
      expect((await http().post(`/exams/${examId}/centres`).set('authorization', `Bearer ${outsiderToken}`).send(body(signed(roles.outsider, 0n, Action.SetCentre, fields as never)))).body.error.code).toBe('FORBIDDEN');

      chain.nextRevert = { errorName: 'TooEarly', args: [BigInt(startTime)] };
      const sig = signed(roles.board, 1n, Action.SetCentre, fields as never);
      const early = await http().post(`/exams/${examId}/centres`).set('authorization', `Bearer ${token}`).send(body(sig)).expect(409);
      expect(early.body.error.code).toBe('TOO_EARLY');
      expect(early.body.error.message).toMatch(/^This paper is still sealed\. It can be released from \d{4}-/);
      expect(await db.centre.count()).toBe(0); // rolled back

      const ok = await http().post(`/exams/${examId}/centres`).set('authorization', `Bearer ${token}`).send(body(sig)).expect(201);
      expect(ok.body.cipherHash).toBe(fields.cipherHash);
      expect(await db.shareBlob.count({ where: { centreId } })).toBe(3);
      const c = await http().get(`/exams/${examId}/centres/${centreId}/cipher`).expect(200);
      expect(c.body.cipherBlob).toBe(b64url(cipher));
    });

    it('committee blob: committee members only', async () => {
      expect((await http().get(`/exams/${examId}/committee`).set('authorization', `Bearer ${token}`).expect(200)).body.committeeBlob).toBe(committeeBlob);
      const ex2 = await login(roles.ex[1]);
      await http().get(`/exams/${examId}/committee`).set('authorization', `Bearer ${ex2}`).expect(200);
      const out = await login(roles.outsider);
      expect((await http().get(`/exams/${examId}/committee`).set('authorization', `Bearer ${out}`)).body.error.code).toBe('FORBIDDEN');
    });
  });

  it('CRON_SECRET opens only the scheduled catch-up (GET for Vercel Cron, POST), never /admin', async () => {
    setConfigForTests({ CRON_SECRET: 'cron-secret-0123456789' });
    const cron = { authorization: 'Bearer cron-secret-0123456789' };
    await http().get('/internal/index').set(cron).expect(200);
    await http().post('/internal/index').set(cron).expect(200);
    expect((await http().get('/admin/relayer').set(cron)).status).toBe(401);
    await http().get('/admin/relayer').set('authorization', `Bearer ${config().ADMIN_TOKEN}`).expect(200);
  });

  /** Forget the last complete run, so the next non-forced read indexes again (a read within 3 s of one is a no-op). */
  const fresh = () => ((app.get(IndexerService) as unknown as { lastDone: number }).lastDone = 0);

  it('indexer: a cursor ahead of the chain head is rescanned instead of stalling', async () => {
    await db.indexerCursor.upsert({ where: { id: CONTRACT.toLowerCase() }, create: { id: CONTRACT.toLowerCase(), lastBlock: 999_999_999n }, update: { lastBlock: 999_999_999n } });
    const r = (await http().post('/internal/index').set('authorization', `Bearer ${config().ADMIN_TOKEN}`).expect(200)).body;
    const c = await db.indexerCursor.findUnique({ where: { id: CONTRACT.toLowerCase() } });
    // rescans from the deploy block; one call does at most MAX_CHUNKS_PER_CALL RPC-sized chunks, committed as it goes (finding 4)
    expect(c!.lastBlock).toBe(config().PAPERTRAIL_DEPLOY_BLOCK + CHUNK * BigInt(MAX_CHUNKS_PER_CALL) - 1n);
    expect(r.done).toBe(false);
  });

  it('indexer: a long backfill makes steady, committed progress across calls and reaches head - 3 (finding 4)', async () => {
    const head = await chain.client.getBlockNumber();
    const perCall = CHUNK * BigInt(MAX_CHUNKS_PER_CALL);
    await db.indexerCursor.update({ where: { id: CONTRACT.toLowerCase() }, data: { lastBlock: head - 2n * perCall - 50_000n } });
    const steps: bigint[] = [];
    for (let i = 0; i < 4; i++) {
      await http().post('/internal/index').set('authorization', `Bearer ${config().ADMIN_TOKEN}`).expect(200);
      steps.push((await db.indexerCursor.findUnique({ where: { id: CONTRACT.toLowerCase() } }))!.lastBlock);
    }
    expect(steps[0]).toBe(head - perCall - 50_000n);
    expect(steps[1]).toBe(head - 50_000n);
    expect(steps[2]).toBe(head - CONFIRMATIONS); // trails the head by CONFIRMATIONS
    expect(steps[3]).toBe(head - CONFIRMATIONS);
  });

  it('indexer: eth_getLogs ranges never exceed the RPC cap of 10,000 blocks', async () => {
    const head = await chain.client.getBlockNumber();
    await db.indexerCursor.update({ where: { id: CONTRACT.toLowerCase() }, data: { lastBlock: head - 35_000n } });
    const orig = chain.client.getLogs;
    const ranges: bigint[] = [];
    chain.client.getLogs = async (p) => {
      if (p.toBlock - p.fromBlock > 10_000n) throw new Error('maximum [from, to] blocks distance: 10000');
      ranges.push(p.toBlock - p.fromBlock + 1n);
      return orig(p);
    };
    try {
      await http().post('/internal/index').set('authorization', `Bearer ${config().ADMIN_TOKEN}`).expect(200);
    } finally {
      chain.client.getLogs = orig;
    }
    expect(ranges).toEqual([10_000n, 10_000n, 10_000n, 5_000n - CONFIRMATIONS]);
  });

  it('indexer: a juror opening the audit trail after a ~52,000-block gap sees it current (one read closes the gap)', async () => {
    const exam = await db.exam.findFirst({ where: { status: 'CREATED' } });
    const before = await db.chainEvent.count({ where: { examId: exam!.onchainId } });
    expect(before).toBeGreaterThan(0);
    // the serverless API slept: the exam's events were never indexed and the cursor is ~52k blocks behind
    const first = await db.chainEvent.findFirst({ where: { examId: exam!.onchainId }, orderBy: { blockNumber: 'asc' } });
    await db.chainEvent.deleteMany({ where: { examId: exam!.onchainId } });
    chain.headOffset += 52_000n; // the chain moved on while nobody called the API
    await db.indexerCursor.update({ where: { id: CONTRACT.toLowerCase() }, data: { lastBlock: first!.blockNumber - 10n } });
    fresh();
    expect((await chain.client.getBlockNumber()) - first!.blockNumber).toBeGreaterThan(52_000n);
    const audit = (await http().get(`/exams/${exam!.onchainId}/audit`).expect(200)).body;
    expect(audit.timeline).toHaveLength(before);
    expect((await db.indexerCursor.findUnique({ where: { id: CONTRACT.toLowerCase() } }))!.lastBlock).toBe((await chain.client.getBlockNumber()) - CONFIRMATIONS);
  });

  it('indexer: a read waits for another instance that holds the indexer lock, then serves current data', async () => {
    chain.headOffset += 20_000n;
    const target = (await chain.client.getBlockNumber()) - CONFIRMATIONS;
    const exam = await db.exam.findFirst({ where: { status: 'CREATED' } });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    // another serverless instance is mid-run: it holds the advisory lock for ~1 s
    const other = app.get(LockService).withLock(LOCK.indexer, () => held);
    fresh();
    await new Promise((r) => setTimeout(r, 100));
    const read = http().get(`/exams/${exam!.onchainId}/audit`).expect(200);
    setTimeout(release, 1_000);
    await Promise.all([other, read]);
    expect((await db.indexerCursor.findUnique({ where: { id: CONTRACT.toLowerCase() } }))!.lastBlock).toBe(target);
  });

  it('indexer: a call stops at its time budget with committed progress; the next call continues', async () => {
    const indexer = app.get(IndexerService);
    const head = await chain.client.getBlockNumber();
    await db.indexerCursor.update({ where: { id: CONTRACT.toLowerCase() }, data: { lastBlock: head - 200_000n } });
    const orig = chain.client.getLogs;
    chain.client.getLogs = async (p) => (await new Promise((r) => setTimeout(r, 60)), orig(p));
    try {
      const r = await indexer.catchUp(true, 150);
      expect(r!.done).toBe(false);
      const mid = (await db.indexerCursor.findUnique({ where: { id: CONTRACT.toLowerCase() } }))!.lastBlock;
      expect(mid).toBeGreaterThanOrEqual(head - 200_000n + CHUNK); // at least one chunk always runs
      expect(mid).toBeLessThan(head - 100_000n);
      const r2 = await indexer.catchUp(true, 60_000);
      expect(r2!.done).toBe(true);
    } finally {
      chain.client.getLogs = orig;
    }
  });

  it('health: warns when the indexer is more than 100 blocks behind after its own catch-up attempt', async () => {
    const head = await chain.client.getBlockNumber();
    await db.indexerCursor.update({ where: { id: CONTRACT.toLowerCase() }, data: { lastBlock: head - 500n } });
    const orig = chain.client.getLogs;
    chain.client.getLogs = async () => {
      throw new Error('upstream RPC unavailable');
    };
    fresh();
    try {
      const h = (await http().get('/health').expect(200)).body;
      expect(Number(h.indexerLagBlocks.value)).toBeGreaterThan(100);
      expect(h.warnings).toContainEqual(expect.stringMatching(/^Indexer is \d+ blocks behind the chain head \(over 100\); the audit trail may be stale\. Catch-up failed: upstream RPC unavailable\.$/));
    } finally {
      chain.client.getLogs = orig;
    }
    // with the RPC back, the health check itself closes the gap and the warning goes away
    const h2 = (await http().get('/health').expect(200)).body;
    expect(Number(h2.indexerLagBlocks.value)).toBeLessThanOrEqual(Number(CONFIRMATIONS) + 1);
    expect(h2.warnings.some((w: string) => w.startsWith('Indexer is'))).toBe(false);
  });

  it('admin endpoints need the admin token; health reports without secrets', async () => {
    expect((await http().post('/internal/index')).status).toBe(401);
    expect((await http().post('/internal/index').set('authorization', 'Bearer wrong-token-0123456789')).status).toBe(401);
    await http().post('/internal/index').set('authorization', `Bearer ${config().ADMIN_TOKEN}`).expect(200);
    const h = await http().get('/health').expect(200);
    expect(h.body.ok).toBe(true);
    // the fake relayer holds 1 QOR: below the 2 QOR threshold, so a faucet warning (ok stays true)
    expect(h.body.warnings).toHaveLength(1);
    expect(h.body.warnings[0]).toMatch(/^Relayer balance is low \(1 QOR, below 2\)\. Claim testnet QOR for qor1fake at https:\/\/dashboard\.qorechain\.io\/faucet\.$/);
    const orig = chain.relayerBalanceWei.bind(chain);
    chain.relayerBalanceWei = async () => 5n * 10n ** 18n; // 5 QOR: healthy, no warning
    expect((await http().get('/health').expect(200)).body.warnings).toEqual([]);
    chain.relayerBalanceWei = orig;
    expect(JSON.stringify(h.body)).not.toContain(config().JWT_SECRET);
  });
});
