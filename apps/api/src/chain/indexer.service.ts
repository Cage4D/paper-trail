/**
 * Event indexer (decision D3: catch-up on read + cron; no long-running watcher on Vercel).
 *
 *  - Our own relayed txs are ingested straight from their receipts (`ingest`), so projections such
 *    as `Released` update immediately.
 *  - `catchUp()` reads PaperTrail logs from the stored cursor towards the head, trailing it by
 *    CONFIRMATIONS blocks (a lagging RPC node cannot make it skip logs). Each chunk commits in its
 *    own short transaction together with the cursor, so a long backfill makes steady progress
 *    across calls instead of rolling back (bug-hunt finding 4).
 *  - Reads (audit, exam view, demo state, release gating) call it before serving, so the trail is
 *    current when someone opens it. On Vercel nothing runs between requests, and the scheduled
 *    pings are unreliable (GitHub throttles `*\/5` crons to every few hours; Vercel Hobby cron is
 *    daily), so a cold start can find the cursor tens of thousands of blocks behind. A call
 *    therefore works in RPC-sized chunks (CHUNK, the node's own range cap) until it reaches the
 *    head or spends its time budget: a ~52k-block gap is six eth_getLogs calls, so it closes
 *    inside one read.
 *  - Concurrency: one run per instance at a time (callers share the in-flight promise), and a
 *    Postgres advisory lock across instances. A read that finds another instance indexing waits
 *    for it (bounded) instead of serving stale data.
 *  - Storage is idempotent on txHash+logIndex; projections update exam/centre/group/script state.
 *    Rows written as "pending" before relaying (rotations, releases, scripts, marks root,
 *    binding) are confirmed here by their events (bug-hunt finding 2).
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { decodeEventLog, type Hex, type Log } from 'viem';
import { PAPERTRAIL_ABI } from '@paper-trail/shared';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LOCK, LockService } from '../common/lock.service.js';
import { ChainService } from './chain.service.js';
import { config } from '../config.js';

/** Blocks per eth_getLogs call. The diana EVM RPC refuses wider ranges ("maximum [from, to] blocks distance: 10000"). */
export const CHUNK = 10_000n;
/** Hard cap per call (1.2M blocks, ~20 days of diana blocks); the time budget usually stops a call first. */
export const MAX_CHUNKS_PER_CALL = 120;
/** A read waits at most this long for the trail to be current before serving what is indexed. */
export const READ_BUDGET_MS = 8_000;
/** The scheduled catch-up (/internal/index) may use most of the 300 s function limit. */
export const CRON_BUDGET_MS = 240_000;
/** A completed run that reached the head this recently makes a non-forced call a no-op. */
const MIN_INTERVAL_MS = 3_000;
/** Cursor catch-up stops this many blocks behind the head. */
export const CONFIRMATIONS = 3n;

export type CatchUpResult = { stored: number; toBlock: bigint; done: boolean };

@Injectable()
export class IndexerService {
  private readonly log = new Logger('Indexer');
  /** When the last run that reached the head finished (ms). */
  private lastDone = 0;
  private running: Promise<CatchUpResult | null> | null = null;
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ChainService) private readonly chain: ChainService,
    @Inject(LockService) private readonly locks: LockService,
  ) {}

  /**
   * Index towards the head. Returns the events stored and the block reached, or null when the
   * trail was already current (non-forced call right after a complete run) or another instance
   * held the indexer lock for the whole budget.
   *
   * @param force   run even if a complete run just finished (after our own relays, cron)
   * @param budgetMs stop starting new chunks after this long (at least one chunk always runs)
   */
  async catchUp(force = false, budgetMs = READ_BUDGET_MS): Promise<CatchUpResult | null> {
    if (this.running) return this.running; // share this instance's in-flight run
    if (!force && Date.now() - this.lastDone < MIN_INTERVAL_MS) return null;
    const deadline = Date.now() + budgetMs;
    this.running = this.locks
      .tryLockWait(LOCK.indexer, budgetMs, () => this.run(deadline))
      .then((r) => {
        if (r?.done) this.lastDone = Date.now();
        return r;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async run(deadline: number): Promise<CatchUpResult> {
    const id = this.chain.address.toLowerCase();
    const head = await this.chain.client.getBlockNumber();
    const latest = head > CONFIRMATIONS ? head - CONFIRMATIONS : 0n;
    const cursor = await this.db.indexerCursor.findUnique({ where: { id } });
    let from = cursor ? cursor.lastBlock + 1n : config().PAPERTRAIL_DEPLOY_BLOCK;
    if (cursor && cursor.lastBlock > head) {
      // impossible on a healthy chain (a cursor from another chain or a test run): rescan rather than stall
      this.log.warn(`cursor ${cursor.lastBlock} is ahead of the chain head ${head}; rescanning from the deploy block`);
      from = config().PAPERTRAIL_DEPLOY_BLOCK;
    }
    let stored = 0;
    let reached = from - 1n;
    for (let n = 0; n < MAX_CHUNKS_PER_CALL && from <= latest && (n === 0 || Date.now() < deadline); n++) {
      const to = from + CHUNK - 1n < latest ? from + CHUNK - 1n : latest;
      const logs = await this.chain.client.getLogs({ address: this.chain.address, fromBlock: from, toBlock: to });
      // one short transaction per chunk: its events + the cursor commit together
      stored += await this.db.$transaction(
        async (tx) => {
          let k = 0;
          for (const l of logs) k += await this.apply(tx, l);
          await tx.indexerCursor.upsert({ where: { id }, create: { id, lastBlock: to }, update: { lastBlock: to } });
          return k;
        },
        { timeout: 20_000 },
      );
      reached = to;
      from = to + 1n;
    }
    const done = from > latest;
    if (stored || !done) this.log.log(`stored ${stored} events up to block ${reached}${done ? '' : ` (${latest - reached} blocks still to index)`}`);
    return { stored, toBlock: reached, done };
  }

  /** Ingest PaperTrail logs from a confirmed receipt (idempotent on txHash+logIndex). */
  async ingest(logs: readonly Log[]): Promise<number> {
    const mine = logs.filter((l) => l.address.toLowerCase() === this.chain.address.toLowerCase());
    if (!mine.length) return 0;
    return this.db.$transaction(async (tx) => {
      let n = 0;
      for (const l of mine) n += await this.apply(tx, l);
      return n;
    });
  }

  async lag(): Promise<bigint | null> {
    const cursor = await this.db.indexerCursor.findUnique({ where: { id: this.chain.address.toLowerCase() } });
    if (!cursor) return null;
    return (await this.chain.client.getBlockNumber()) - cursor.lastBlock;
  }

  private async apply(tx: Prisma.TransactionClient, l: Log): Promise<number> {
    let ev: { eventName: string; args: Record<string, unknown> };
    try {
      ev = decodeEventLog({ abi: PAPERTRAIL_ABI, data: l.data, topics: l.topics }) as unknown as typeof ev;
    } catch {
      return 0;
    }
    const a = ev.args;
    const examId = (a.examId as string | undefined)?.toLowerCase() ?? null;
    const centreId = (a.centreId as string | undefined)?.toLowerCase() ?? null;
    const data = JSON.parse(JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    const created = await tx.chainEvent.createMany({
      data: [{ name: ev.eventName, examId, centreId, data, txHash: l.transactionHash as Hex, blockNumber: l.blockNumber!, logIndex: l.logIndex! }],
      skipDuplicates: true,
    });
    if (!created.count) return 0;
    switch (ev.eventName) {
      case 'ExamCreated':
        await tx.exam.updateMany({ where: { onchainId: examId! }, data: { status: 'CREATED', createTx: l.transactionHash } });
        break;
      case 'CentreSet':
        await tx.centre.updateMany({ where: { onchainId: centreId!, exam: { onchainId: examId! } }, data: { confirmed: true, setTx: l.transactionHash } });
        break;
      case 'EpochChanged': {
        const board = (a.board as string).toLowerCase();
        const epoch = Number(a.epoch);
        await tx.centre.updateMany({ where: { onchainId: centreId!, exam: { boardAddr: board } }, data: { currentEpoch: epoch } });
        // confirm the pending envelope row for this (board, group, epoch) if its member list is the one signed on chain
        const env = await tx.epochEnvelope.findFirst({ where: { boardAddr: board, groupChainId: centreId!, epoch, membersHash: (a.membersHash as string).toLowerCase() } });
        if (env && !env.confirmed) {
          await tx.epochEnvelope.update({ where: { id: env.id }, data: { confirmed: true, txHash: l.transactionHash } });
          for (const address of env.added) await tx.member.create({ data: { boardAddr: board, groupKey: env.groupKey, role: env.role, address, addedEpoch: epoch } });
          if (env.removed.length) await tx.member.updateMany({ where: { boardAddr: board, groupKey: env.groupKey, address: { in: env.removed }, active: true }, data: { active: false, removedEpoch: epoch } });
        }
        break;
      }
      case 'ShareReleased':
        await tx.shareBlob.updateMany({
          where: { examId: examId!, centreId: centreId!, examinerAddr: (a.examiner as string).toLowerCase() },
          data: { releaseTx: l.transactionHash, releasedEpoch: Number(a.epoch) },
        });
        break;
      case 'Released':
        await tx.centre.updateMany({ where: { onchainId: centreId!, exam: { onchainId: examId! } }, data: { released: true } });
        break;
      case 'ScriptSubmitted':
        await tx.script.updateMany({ where: { examId: examId!, pseudonymHash: (a.pseudonymHash as string).toLowerCase(), txHash: null }, data: { txHash: l.transactionHash } });
        break;
      case 'MarksPublished':
        await tx.exam.updateMany({ where: { onchainId: examId!, marksRoot: (a.merkleRoot as string).toLowerCase() }, data: { marksStatus: 'PUBLISHED', marksTx: l.transactionHash } });
        break;
      case 'IdentityBound':
        await tx.user.updateMany({ where: { evmAddress: (a.role as string).toLowerCase(), bindStatementHash: (a.statementHash as string).toLowerCase() }, data: { bindRelayTx: l.transactionHash } });
        break;
    }
    return 1;
  }
}
