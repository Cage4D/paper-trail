/**
 * Juror key mode (JUROR_KEY_MODE; off by default). A juror plays Examiner 2 with a role key made in
 * their own browser: the secret never reaches this server.
 *
 *  - fund(): a fresh browser key has no QOR to pay for registering its keys (2 native txs, 0.1 QOR
 *    each). The relayer sends it a small, capped drip: only to a new address (no balance, no PQC or
 *    KEM key registered), once per address, a few per IP per hour, a fixed number per day, and never
 *    when the relayer itself is below a floor. Every drip is logged and recorded (JurorDrip).
 *  - verifyExaminer(): before a demo seals share 2 to the juror's key, the juror's recipient card
 *    must verify against the keys registered ON CHAIN for that address: the ML-DSA-87 key from the
 *    pqcKeyStatus precompile and the ML-KEM-1024 key from the QoreSeal KEM registry (the public-data
 *    equivalent of core's roleStatus, which needs the secret key). A card the API made up, or one
 *    for keys that aren't registered, is refused.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { formatEther, parseEther, type Hex } from 'viem';
import { parseAddress } from '@qorechain/qoresign';
import { checkRecipientCard, fromHex } from '@paper-trail/core';
import type { SealRecipient } from '@qorechain/qoreseal';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChainService } from '../chain/chain.service.js';
import { LOCK, LockService } from '../common/lock.service.js';
import { RateLimitService } from '../common/rate-limit.service.js';
import { ApiError } from '../common/api-error.js';
import { config } from '../config.js';

export const DRIP = {
  /** 0.3 QOR: registration costs 0.2 QOR (two native txs); the rest is headroom. */
  uqor: 300_000n,
  /** Refuse to drip when the relayer holds less than this (it pays every demo's EVM txs). */
  relayerFloorQor: '5',
  perIp: { count: 3, windowMs: 60 * 60_000 },
  /** Drips per rolling 24 h, across everyone: at most 12 QOR a day. */
  perDay: 40,
} as const;

export interface JurorExaminer {
  evm: Hex; // lower-case 0x
  address: string; // qor1
  recipient: SealRecipient;
}

@Injectable()
export class JurorService {
  private readonly log = new Logger('Juror');
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ChainService) private readonly chain: ChainService,
    @Inject(LockService) private readonly locks: LockService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
  ) {}

  enabled(): boolean {
    return config().JUROR_KEY_MODE === true;
  }

  assertEnabled() {
    if (!this.enabled()) throw new ApiError('JUROR_UNAVAILABLE', { reason: 'it is switched off on this server' });
  }

  async fund(address: string, ip: string) {
    this.assertEnabled();
    const qor = parseAddress(address).bech32;
    await this.limits.hit(`juror-fund:${ip}`, DRIP.perIp.count, DRIP.perIp.windowMs);
    if (await this.db.jurorDrip.findUnique({ where: { address: qor } })) throw new ApiError('JUROR_UNAVAILABLE', { reason: 'this key was already given testnet QOR' });
    const since = new Date(Date.now() - 24 * 3600_000);
    if ((await this.db.jurorDrip.count({ where: { createdAt: { gte: since }, status: { not: 'FAILED' } } })) >= DRIP.perDay)
      throw new ApiError('JUROR_UNAVAILABLE', { reason: "today's budget of testnet QOR for juror keys is used up" });
    const relayerWei = await this.chain.relayerBalanceWei();
    if (relayerWei < parseEther(DRIP.relayerFloorQor)) {
      this.log.warn(`drip refused: relayer at ${formatEther(relayerWei)} QOR, below ${DRIP.relayerFloorQor}`);
      throw new ApiError('JUROR_UNAVAILABLE', { reason: 'the relayer is low on testnet QOR' });
    }
    // only a brand-new key: nothing in it, nothing registered
    const evm = parseAddress(qor).hex as Hex;
    const [bal, pqc, kem] = await Promise.all([this.chain.balanceWei(qor), this.chain.pqcKeyStatus(evm), this.chain.kemKey(qor)]);
    if (bal > 0n || pqc.registered || kem) throw new ApiError('JUROR_UNAVAILABLE', { reason: 'only a brand-new key with no QOR and no registered keys can be funded' });

    // claim the address first (primary key): two concurrent requests can't both be paid
    try {
      await this.db.jurorDrip.create({ data: { address: qor, ip, uqor: DRIP.uqor, status: 'PENDING' } });
    } catch {
      throw new ApiError('JUROR_UNAVAILABLE', { reason: 'this key was already given testnet QOR' });
    }
    let txHash: string;
    try {
      // a native send advances the relayer's sequence = its EVM nonce: never alongside a relay
      txHash = await this.locks.withLock(LOCK.relay, () => this.chain.sendNative(qor, DRIP.uqor));
    } catch (e) {
      await this.db.jurorDrip.delete({ where: { address: qor } }).catch(() => undefined);
      this.log.error(`drip to ${qor} failed: ${e instanceof Error ? e.message.split('\n')[0] : 'unknown'}`);
      throw new ApiError('JUROR_UNAVAILABLE', { reason: 'sending testnet QOR to your key failed' });
    }
    await this.db.jurorDrip.update({ where: { address: qor }, data: { status: 'SENT', txHash } });
    this.log.log(`drip ${DRIP.uqor} uqor to ${qor} ip=${ip} tx=${txHash}`);
    return { address: qor, uqor: DRIP.uqor.toString(), qor: formatEther(DRIP.uqor * 10n ** 12n), txHash, explorer: `${this.chain.explorer}/tx/${txHash}` };
  }

  /** The juror's card, checked against the keys registered on chain for that address. */
  async verifyExaminer(ex: { address: string; recipientCard: Record<string, unknown> }): Promise<JurorExaminer> {
    this.assertEnabled();
    let parsed: { bech32: string; hex: string };
    try {
      parsed = parseAddress(ex.address);
    } catch {
      throw new ApiError('VALIDATION_FAILED', { fields: 'examiner2.address' });
    }
    const evm = parsed.hex.toLowerCase() as Hex;
    const [pqc, kem] = await Promise.all([this.chain.pqcKeyStatus(evm), this.chain.kemKey(parsed.bech32)]);
    if (!pqc.registered || pqc.algorithmId !== 1 || !kem) throw new ApiError('KEY_NOT_REGISTERED');
    let recipient: SealRecipient;
    try {
      recipient = checkRecipientCard(ex.recipientCard as never, { pqPublicKey: fromHex(pqc.pubkey), mlkemPublicKey: kem, address: parsed.bech32 });
    } catch {
      throw new ApiError('VALIDATION_FAILED', { fields: "examiner2.recipientCard (doesn't match the keys registered on QoreChain for this address)" });
    }
    return { evm, address: parsed.bech32, recipient };
  }
}
