/**
 * Juror key mode (JUROR_KEY_MODE): the juror plays Examiner 2 with their own key. Local test DB +
 * FakeChain (real ML-DSA-87 verification). The "browser" here is this test: it holds the juror's
 * key and does what the web worker does (SIWQ, open the share, re-seal to the verified
 * invigilators, sign Release); the API only checks and relays.
 */
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getAddress, type Hex } from 'viem';
import {
  Action, b64url, buildAction, checkRecipientCard, createRoleKey, examIdFor, fromB64url, membersHash, prepareRelease, recipientCardFor, roleKeyFromMnemonic,
  signAction, signSignIn, toHex, type RoleKey,
} from '@paper-trail/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app.factory.js';
import { ChainService } from './chain/chain.service.js';
import { PrismaService } from './prisma/prisma.service.js';
import { DemoService, DEMO_ROLES } from './demo/demo.service.js';
import { DRIP } from './demo/juror.service.js';
import { FakeChain } from './testing/fake-chain.js';
import { setConfigForTests } from './config.js';

const CONTRACT = getAddress(process.env.PAPERTRAIL_ADDRESS!);
const QOR = 10n ** 18n;

describe.runIf(!!process.env.DATABASE_URL && !!process.env.DEMO_MNEMONICS)('juror key mode', () => {
  let app: INestApplication;
  let db: PrismaService;
  const chain = new FakeChain(CONTRACT);
  const m = JSON.parse(process.env.DEMO_MNEMONICS!) as Record<string, string>;
  const keys: RoleKey[] = DEMO_ROLES.map((r) => roleKeyFromMnemonic(m[r]));
  keys.forEach((k) => chain.register(k));
  chain.examIdFn = examIdFor;
  const juror = createRoleKey(); // made "in the browser"; registered on chain below
  const stranger = createRoleKey(); // another registered key (not this demo's examiner)
  const http = () => request(app.getHttpServer());
  const resetLimits = () => db.rateLimit.deleteMany();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(ChainService).useValue(chain).compile();
    app = mod.createNestApplication({ bodyParser: false, logger: false });
    configureApp(app);
    await app.init();
    db = app.get(PrismaService);
    for (const t of ['relayJob', 'chainEvent', 'mark', 'script', 'scriptTicket', 'rateLimit', 'member', 'epochEnvelope', 'boardState', 'bindChallenge', 'identityMap', 'demo', 'shareBlob', 'centre', 'exam', 'authChallenge', 'user', 'indexerCursor', 'jurorDrip'] as const)
      await (db[t] as { deleteMany: () => Promise<unknown> }).deleteMany();
    const all = [...keys, juror, stranger];
    app.get(DemoService).resolveRecipients = async (a) => {
      expect(membersHash(a.members.map((x) => x.address))).toBe((await db.epochEnvelope.findFirst({ where: { groupChainId: a.groupChainId.toLowerCase(), epoch: a.epoch, confirmed: true } }))!.membersHash);
      return a.members.map((x) => {
        const k = all.find((y) => y.evm.toLowerCase() === x.address)!;
        return checkRecipientCard(x.card, { pqPublicKey: k.pq.publicKey, mlkemPublicKey: k.seal.mlkemPublicKey, address: k.address });
      });
    };
  });
  afterAll(async () => {
    setConfigForTests({ JUROR_KEY_MODE: false });
    await app?.close();
  });

  describe('the flag', () => {
    it('is off by default: no drip, no juror demo, no juror release; the bot flow is untouched', async () => {
      setConfigForTests({ JUROR_KEY_MODE: false });
      expect((await http().get('/demo/juror/mode').expect(200)).body).toEqual({ enabled: false });
      const f = await http().post('/demo/juror/fund').send({ address: juror.address }).expect(503);
      expect(f.body.error.code).toBe('JUROR_UNAVAILABLE');
      expect(f.body.error.message).toMatch(/switched off on this server.*demo Examiner 2 instead/);
      expect((await http().post('/demo/start').send({ examiner2: { address: juror.address, recipientCard: recipientCardFor(juror) } }).expect(503)).body.error.code).toBe('JUROR_UNAVAILABLE');
      expect(chain.nativeSends).toHaveLength(0);
      setConfigForTests({ JUROR_KEY_MODE: true });
      expect((await http().get('/demo/juror/mode').expect(200)).body).toEqual({ enabled: true });
    });
  });

  describe('POST /demo/juror/fund (the capped drip)', () => {
    beforeEach(async () => {
      setConfigForTests({ JUROR_KEY_MODE: true });
      chain.relayerWei = 20n * QOR;
      await resetLimits();
    });

    it('sends 0.3 QOR once to a brand-new key, and records it', async () => {
      const r = (await http().post('/demo/juror/fund').send({ address: juror.address }).expect(200)).body;
      expect(r).toMatchObject({ address: juror.address, uqor: '300000', qor: '0.3' });
      expect(r.explorer).toMatch(/^https:\/\/explore\.qore\.network\/tx\//);
      expect(chain.nativeSends.at(-1)).toMatchObject({ to: juror.address, uqor: DRIP.uqor });
      expect(await db.jurorDrip.findUnique({ where: { address: juror.address } })).toMatchObject({ status: 'SENT', txHash: r.txHash });
      // a second claim for the same address is refused (and nothing is sent)
      const n = chain.nativeSends.length;
      expect((await http().post('/demo/juror/fund').send({ address: juror.address }).expect(503)).body.error.message).toMatch(/already given testnet QOR/);
      expect(chain.nativeSends).toHaveLength(n);
    });

    it('refuses an address that already holds QOR or has keys registered', async () => {
      const rich = createRoleKey();
      chain.balances.set(rich.address, 1n);
      expect((await http().post('/demo/juror/fund').send({ address: rich.address }).expect(503)).body.error.message).toMatch(/brand-new key/);
      const registered = keys[0];
      expect((await http().post('/demo/juror/fund').send({ address: registered.address }).expect(503)).body.error.message).toMatch(/brand-new key/);
    });

    it('refuses when the relayer is below 5 QOR', async () => {
      chain.relayerWei = 4n * QOR;
      const n = chain.nativeSends.length;
      expect((await http().post('/demo/juror/fund').send({ address: createRoleKey().address }).expect(503)).body.error.message).toMatch(/relayer is low on testnet QOR/);
      expect(chain.nativeSends).toHaveLength(n);
    });

    it(`limits each IP to ${DRIP.perIp.count} per hour`, async () => {
      for (let i = 0; i < DRIP.perIp.count; i++) await http().post('/demo/juror/fund').send({ address: createRoleKey().address }).expect(200);
      expect((await http().post('/demo/juror/fund').send({ address: createRoleKey().address }).expect(429)).body.error.code).toBe('RATE_LIMITED');
    });

    it(`caps the total at ${DRIP.perDay} drips per 24 hours`, async () => {
      const have = await db.jurorDrip.count();
      await db.jurorDrip.createMany({ data: Array.from({ length: DRIP.perDay - have }, (_, i) => ({ address: `qor1filler${i}`, ip: 'x', uqor: DRIP.uqor, status: 'SENT' })) });
      expect((await http().post('/demo/juror/fund').send({ address: createRoleKey().address }).expect(503)).body.error.message).toMatch(/budget of testnet QOR for juror keys is used up/);
      await db.jurorDrip.deleteMany({ where: { address: { startsWith: 'qor1filler' } } });
    });

    it('a failed send is reported, not recorded, so the key can try again', async () => {
      const k = createRoleKey();
      chain.failNextSend = true;
      expect((await http().post('/demo/juror/fund').send({ address: k.address }).expect(503)).body.error.message).toMatch(/sending testnet QOR to your key failed/);
      expect(await db.jurorDrip.findUnique({ where: { address: k.address } })).toBeNull();
      await http().post('/demo/juror/fund').send({ address: k.address }).expect(200);
    });

    it('validates the address', async () => {
      expect((await http().post('/demo/juror/fund').send({ address: '0x1234' }).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('POST /demo/start with the juror as Examiner 2', () => {
    let demoId: string;
    let start: Record<string, any>;
    let token: string;

    beforeAll(async () => {
      setConfigForTests({ JUROR_KEY_MODE: true });
      await resetLimits();
    });

    it("refuses a key whose PQC and KEM keys aren't registered on chain yet", async () => {
      const r = await http().post('/demo/start').send({ examiner2: { address: juror.address, recipientCard: recipientCardFor(juror) } }).expect(412);
      expect(r.body.error.code).toBe('KEY_NOT_REGISTERED');
      // the juror's browser registers both keys (ensureRoleOnChain); the fake chain now knows them
      chain.register(juror);
      chain.register(stranger);
    });

    it("refuses a card that doesn't match the keys registered for that address", async () => {
      const r = await http().post('/demo/start').send({ examiner2: { address: juror.address, recipientCard: recipientCardFor(stranger) } }).expect(400);
      expect(r.body.error.params.fields).toMatch(/recipientCard/);
      const tampered = { ...recipientCardFor(juror), x25519PublicKey: recipientCardFor(stranger).x25519PublicKey };
      expect((await http().post('/demo/start').send({ examiner2: { address: juror.address, recipientCard: tampered } }).expect(400)).body.error.params.fields).toMatch(/recipientCard/);
      expect((await http().post('/demo/start').send({ examiner2: { address: keys[2].address, recipientCard: recipientCardFor(keys[2]) } }).expect(400)).body.error.params.fields).toMatch(/a demo key/);
    });

    it("starts with the juror's key as Examiner 2: share 2 is sealed to it, the others stay bots", async () => {
      await resetLimits();
      start = (await http().post('/demo/start').send({ examiner2: { address: juror.address, recipientCard: recipientCardFor(juror) } }).expect(201)).body;
      demoId = start.demoId;
      expect(start.examiner2).toEqual({ mode: 'juror', address: juror.evm.toLowerCase(), roleAddress: juror.address });
      expect(start.roles.examiner2).toMatchObject({ roleAddress: juror.address, label: 'Examiner 2 (you, your own key)' });
      expect(start.roles.examiner1.roleAddress).toBe(keys[1].address);
      expect(start.label).toMatch(/Examiner 2 is your own key.*never sees it/);
      await app.get(DemoService).whenSetUp(demoId);
      const v = (await http().get(`/demo/${demoId}`).expect(200)).body;
      expect(v.steps.at(-1)).toMatchObject({ name: 'set', ok: true });
      expect(v.examiner2).toEqual({ mode: 'juror', address: juror.evm.toLowerCase(), roleAddress: juror.address });
      expect(v.exam.examiners[1]).toBe(juror.evm.toLowerCase());
    });

    it('the server refuses to release as Examiner 2 itself (it has no such key here)', async () => {
      const r = await http().post(`/demo/${demoId}/act`).send({ as: 'examiner2', action: 'release' }).expect(409);
      expect(r.body.error.code).toBe('JUROR_KEY_ONLY');
    });

    // ── what the juror's browser does (web worker) ──
    async function signIn(k: RoleKey) {
      const { body } = await http().post('/auth/siwq/challenge').send({ address: k.address }).expect(200);
      return (await http().post('/auth/siwq/verify').send({ message: body.message, signature: signSignIn(k, body.message) }).expect(200)).body.token as string;
    }
    async function signedRelease(k: RoleKey, opts: { tamper?: boolean; signWith?: RoleKey } = {}) {
      const centreId = start.centres.A as Hex;
      const share = (await http().get(`/exams/${start.examId}/centres/${centreId}/my-share`).set('authorization', `Bearer ${token}`).expect(200)).body;
      const g = (await http().get(`/exams/${start.examId}/centres/${centreId}/invigilators`).expect(200)).body;
      const invigilators = await app.get(DemoService).resolveRecipients({ evmRpc: '', rest: '', contract: CONTRACT, board: g.board, groupChainId: g.groupChainId, epoch: g.epoch, epochTx: g.epochTx, members: g.members });
      const r = prepareRelease({ shareEnvelope: fromB64url(share.sealedToExaminer), examinerKeys: k.seal, examinerIndex: share.examinerIndex, examId: start.examId, centreId, epoch: g.epoch, invigilators });
      const nonce = await chain.nonceOf(k.evm);
      const built = buildAction(Action.Release, { examId: start.examId, centreId, blobHash: r.blobHash, examiner: k.evm, epoch: BigInt(g.epoch) }, { chainId: 9800, contract: CONTRACT, signer: k.evm, nonce });
      const sig = signAction((opts.signWith ?? k).pq.secretKey, built.digest);
      if (opts.tamper) sig[200] ^= 1;
      return { centre: 'A', releasedBlob: b64url(r.blob), blobHash: r.blobHash, epoch: g.epoch, signature: toHex(sig) };
    }

    it('signs in with SIWQ and opens share 2 with the juror key', async () => {
      token = await signIn(juror);
      expect(token).toBeTruthy();
    });

    it('a release at the countdown edge gets the same TOO_EARLY answer as the bot (the web retries)', async () => {
      chain.nextRevert = { errorName: 'TooEarly', args: [BigInt(Math.floor(Date.parse(start.startTime) / 1000))] };
      const r = (await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror)).expect(200)).body;
      expect(r).toMatchObject({ beat: 2, ok: false, refusedByContract: true, error: { code: 'TOO_EARLY' } });
    });

    it("refuses a release whose signature doesn't verify, before sending anything", async () => {
      await db.demo.update({ where: { id: demoId }, data: { startTime: new Date(Date.now() - 1000) } });
      const sent = chain.sent.length;
      const forged = await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror, { tamper: true })).expect(401);
      expect(forged.body.error.code).toBe('BAD_SIGNATURE');
      // a genuine ML-DSA-87 signature, but by another registered key
      const other = await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror, { signWith: stranger })).expect(401);
      expect(other.body.error.code).toBe('BAD_SIGNATURE');
      expect(chain.sent.length).toBe(sent);
    });

    it('only the juror who is Examiner 2 can use it, signed in', async () => {
      const body = await signedRelease(juror);
      await http().post(`/demo/${demoId}/juror/release`).send(body).expect(401);
      const strangerToken = await signIn(stranger);
      expect((await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${strangerToken}`).send(body).expect(403)).body.error.code).toBe('NOT_EXAMINER');
    });

    it("bot Examiner 1 + the juror's own signed release → Released; the server only relayed it", async () => {
      expect((await http().post(`/demo/${demoId}/act`).send({ as: 'examiner1', action: 'release' }).expect(200)).body).toMatchObject({ ok: true, count: 1 });
      const sent = chain.sent.length;
      const r = (await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror)).expect(200)).body;
      expect(r).toMatchObject({ beat: 3, ok: true, centre: 'A', count: 2, released: true, signedIn: 'browser', relayedOnly: true, signer: { roleAddress: juror.address } });
      expect(chain.sent.slice(sent)).toHaveLength(1);
      expect(chain.sent.at(-1)!.functionName).toBe('release');
      expect((chain.sent.at(-1)!.args as Hex[])[3].toLowerCase()).toBe(juror.evm.toLowerCase()); // signed for the juror's address
      const v = (await http().get(`/demo/${demoId}`).expect(200)).body;
      expect(v.steps.at(-1)).toMatchObject({ beat: 3, name: 'release by examiner2', ok: true, summary: "centre A: 2 of 2 → Released (signed in the juror's browser, relayed unchanged)" });
      // A1 opens it: the juror's share really was one of the two
      expect((await http().post(`/demo/${demoId}/act`).send({ as: 'invigilatorA1', action: 'open' }).expect(200)).body).toMatchObject({ opened: true, authentic: true });
    });

    it('a second release attempt is ALREADY_RELEASED', async () => {
      expect((await http().post(`/demo/${demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror)).expect(409)).body.error.code).toBe('ALREADY_RELEASED');
    });

    it('a bot-mode demo has no juror release', async () => {
      await resetLimits();
      const bot = (await http().post('/demo/start').expect(201)).body;
      expect(bot.examiner2).toEqual({ mode: 'bot' });
      await app.get(DemoService).whenSetUp(bot.demoId);
      expect((await http().post(`/demo/${bot.demoId}/juror/release`).set('authorization', `Bearer ${token}`).send(await signedRelease(juror)).expect(400)).body.error.params.fields).toMatch(/bot Examiner 2/);
    });
  });
});
