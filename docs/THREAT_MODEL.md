# Threat model

What Paper Trail defends against, how, and the test or on-chain record that shows it. "Live" rows link
to recorded runs on `qorechain-diana` (EVM chain 9800, contract
[`0xbe6b…cf8F`](https://explore.qore.network/address/0xbe6b208Bc8990a68740053Dad68624914812cf8F)).
Where a defence has a limit, it is stated in the same row.

Roles: the **board** sets the exam and runs the centre teams; three **examiners** each hold one share of
each centre's paper key; **invigilators** open their centre's paper; **markers** read sealed scripts. The
**API/relayer** stores ciphertext and pays for transactions.

## Summary

| Attack | Defence | Proof |
|---|---|---|
| Early release | The contract refuses `release` before the start time | `test08_release_tooEarly`; live refusal in every demo |
| One examiner releases alone | 2-of-3 key split; `Released` needs two different examiners | `split.test` "one share alone"; `test10`, `test11`; API `NOT_RELEASED` gating |
| Forged or replayed action signature | ML-DSA-87 signature per action, verified on chain; per-signer nonce, domain-separated digest | `test04*`–`test06*`; live byte-flip → `BadSignature` |
| Malicious API or relayer | Can't sign, can't add a recipient, can't swap a paper unnoticed | `testFuzz15`; `verify.test`; `flow.test` `COMMITMENT_MISMATCH` |
| Removed invigilator | QoreSeal epoch groups; releases sealed to the current epoch, which is signed and checked on chain | `groups.test`, `flow.test`, `test_release_staleEpochRefused`; live `NOT_A_MEMBER` |
| Record now, decrypt after quantum computers | Every secret is sealed with ML-KEM-1024 (hybrid with X25519) or AES-256; only hashes go on chain | Kits and parameters below |
| Committee member leaks and frames a centre | **Not prevented.** Attribution names "the centre or the committee" | `detect.test`; demo copy |
| Metadata | **Public by design**: who, when, sizes, counts | Listed below |
| QoreSeal is v0.1.0 | Pre-audit dependency; testnet only; extra binding around it | Listed below |

## 1. Early release

**Attack.** An examiner (or two colluding examiners, or the relayer) releases a centre's paper before the
exam starts.

**Defence.** `PaperTrail.release` reverts `TooEarly(startTime)` while `block.timestamp < startTime`
([`PaperTrail.sol` L213](../packages/contracts/src/PaperTrail.sol#L213)). The start time is fixed in the
board-signed `createExam`; a centre can't be added or changed after it (`SetupClosed`). The time is the
chain's block time, not the server's clock.

**Proof.** Foundry [`test08_release_tooEarly`](../packages/contracts/test/PaperTrail.t.sol#L217),
[`test07_setCentre_afterStart`](../packages/contracts/test/PaperTrail.t.sol#L185). Live: beat 2 of every
demo is a real simulation of the release on chain that reverts with `TooEarly`
([`scripts/out/demo-e2e-deployed.json`](../scripts/out/demo-e2e-deployed.json), beat 2;
[`scripts/out/juror-e2e.json`](../scripts/out/juror-e2e.json), "juror's early release").

**Limit.** Block time can trail wall-clock time by a block or two; the app retries for ~20 s at the edge.

## 2. A single examiner releasing alone

**Attack.** One examiner opens the paper with their own share, or releases twice to count as two.

**Defence.** Each centre's paper key is split 2-of-3 with Shamir secret sharing and each share is sealed
to one examiner ([`split.ts`](../packages/core/src/split.ts)); one share reveals nothing. On chain,
`release` counts each examiner once per centre and emits `Released` only at the second distinct examiner.
The API serves released shares only after the `Released` event is indexed (`409 NOT_RELEASED` before).

**Proof.** [`split.test.ts`](../packages/core/test/split.test.ts) "one share alone cannot decrypt";
[`flow.test.ts`](../packages/core/test/flow.test.ts) "one released share alone, or the same examiner
twice, is not enough"; Foundry [`test10_release_twice`](../packages/contracts/test/PaperTrail.t.sol#L255),
[`test11_twoReleases_releasedOnce_currentEpoch`](../packages/contracts/test/PaperTrail.t.sol#L270);
[`phase5.spec.ts`](../apps/api/src/phase5.spec.ts) "Released gating". Live: two `ShareReleased` and one
`Released` event per centre on every demo's audit trail.

## 3. A forged or replayed action signature

**Attack.** Someone (the relayer included) submits an action the role holder never signed, replays an
old one, or reuses a signature on another action, contract or chain.

**Defence.** Every state change carries an ML-DSA-87 signature by the role holder over
`keccak256(DOMAIN, chainId, contract, action, signer, nonce, payloadHash)`
([`actions.ts`](../packages/core/src/actions.ts)). The contract checks the signer's registered key with
the `pqcKeyStatus` precompile and the signature with `pqcVerify` (`_auth`,
[L278](../packages/contracts/src/PaperTrail.sol#L278)), and increments the signer's nonce. The relayer
also runs `pqcVerify` (read-only) before paying gas, so a forgery costs it nothing.

**Proof.** Foundry [`test04_badSignature_tampered`](../packages/contracts/test/PaperTrail.t.sol#L74),
`test04b_badSignature_wrongSigner`, `test04c`, `test04d_badSignature_tamperedPayload`,
[`test05_replay`](../packages/contracts/test/PaperTrail.t.sol#L129), `test05b`,
`test06_wrongAction`, `test06b_wrongContract`, `test06c_wrongChainId`; digests identical in TypeScript and
Solidity ([`DigestVectors.t.sol`](../packages/contracts/test/DigestVectors.t.sol),
[`actions.test.ts`](../packages/core/test/actions.test.ts)). Live with the real precompiles: a genuine
signature passes and the same signature with one byte flipped reverts `BadSignature`
([`scripts/findings/out/live-negative.json`](../scripts/findings/out/live-negative.json); PaperTrail v1,
same `_auth`). API: [`juror.spec.ts`](../apps/api/src/juror.spec.ts) "refuses a release whose signature
doesn't verify, before sending anything".

## 4. A malicious API or relayer

**What it can't do.**
- **Forge an action:** it holds no role keys (see §3). Foundry
  [`testFuzz15_untrustedRelayer`](../packages/contracts/test/PaperTrail.t.sol#L444): any account can relay
  and valid actions still succeed; the relayer adds no authority.
- **Read a paper or a script:** it stores only ciphertexts, sealed envelopes and hashes
  ([`split.test.ts`](../packages/core/test/split.test.ts) "publishes only ciphertexts, envelopes and
  hashes").
- **Slip its own key into a team:** before sealing anything, a client rebuilds the recipients from the
  chain (`resolveGroupRecipients`): the board-signed `membersHash` in the `EpochChanged` event, the
  current epoch, and every member's card against their on-chain ML-DSA-87 and ML-KEM-1024 keys.
  [`verify.test.ts`](../packages/core/test/verify.test.ts): an added member, a swapped card, a stale epoch
  and an event from another contract are all refused;
  [`verify-live.test.ts`](../packages/core/test/verify-live.test.ts) runs the check against a real exam.
- **Serve a different paper unnoticed:** an opened copy must hash (SHA3-256) to the commitment the board
  signed on chain, or it fails with `COMMITMENT_MISMATCH`
  ([`flow.test.ts`](../packages/core/test/flow.test.ts) "a tampered copy or a wrong commitment fails").
  `/verify` reads the commitment straight from the contract, not from the API.
- **Alter a browser's key registration:** the `/chain/*` relay forwards allowlisted reads and
  already-signed transactions byte for byte ([`chain-relay.spec.ts`](../apps/api/src/chain-relay.spec.ts)).

**What it can do.** Withhold service (liveness depends on it; nothing is lost, and anyone can relay a
signed action); delay or reorder relays; see metadata (§8). **In judge mode the server holds the DEMO role
keys** and acts for every bot role, so the demo does not show the server's blindness for those roles; it
shows the on-chain checks the server's own actions must pass.

## 5. A removed invigilator

**Attack.** An invigilator removed from a centre's team keeps opening what the centre receives.

**Defence.** Each centre's team is a QoreSeal epoch group run by the board; a removal starts a new epoch
whose key is sealed only to the remaining members, and the board-signed `membersHash` is recorded on chain
(`EpochChanged`). An examiner seals their released share to the members of the **current** epoch and signs
that epoch into the release; the contract refuses a release for a stale epoch, and the API refuses a blob
not sealed to exactly the current members.

**Proof.** [`groups.test.ts`](../packages/core/test/groups.test.ts) "a removed invigilator cannot open any
later epoch"; [`flow.test.ts`](../packages/core/test/flow.test.ts) "the removed invigilator cannot open the
release made after removal"; Foundry
[`test_release_staleEpochRefused`](../packages/contracts/test/PaperTrail.t.sol#L394) and the live finding
[`stale-epoch.json`](../scripts/findings/out/stale-epoch.json); [`phase5.spec.ts`](../apps/api/src/phase5.spec.ts)
"a release sealed to the OLD members is refused". Live: beat 5 of every demo
([`demo-e2e-deployed.json`](../scripts/out/demo-e2e-deployed.json): "centre A group key, epoch 2 →
NOT_A_MEMBER; a candidate script → NOT_A_RECIPIENT").

**Limit.** Removal is not retroactive: a removed invigilator can still read what was released while they
were a member. The board, which runs the groups, can read what is sealed to them (by design; it never
holds two shares unless two examiners release).

## 6. "Record now, decrypt after quantum computers"

**Attack.** Someone stores today's ciphertexts and transactions and decrypts them once a large quantum
computer exists.

**Defence.** Nothing confidential is protected by classical public-key crypto alone:

| Secret | Protection |
|---|---|
| Each centre's paper | AES-256-GCM (≈128-bit against Grover's algorithm) under a per-centre key that exists only as 2-of-3 shares |
| Key shares, committee bundle, released shares, centre epoch keys, scripts, identity map | QoreSeal hybrid **ML-KEM-1024** + X25519 (an attacker must break both; ML-KEM-1024 carries the post-quantum security) |
| Role keys in the browser | Argon2id + AES-256-GCM, never sent anywhere |
| On chain | Only hashes (SHA3-256 commitments, keccak digests), addresses, epochs and **ML-DSA-87** signatures |

**Proof.** The kits in use ([`@qorechain/qoreseal`](https://www.npmjs.com/package/@qorechain/qoreseal)
0.1.0, [`@qorechain/pqc`](https://www.npmjs.com/package/@qorechain/pqc)); seal/open round trips in
[`packages/core/test`](../packages/core/test). Signature size on chain: 4,627 bytes (ML-DSA-87), checked by
`pqcVerify` (`actions.test.ts` "signAction produces a 4,627-byte ML-DSA-87 signature").

**Limits.** Authentication uses classical signatures in two places, which matter for forgery today, not for
confidentiality later: QoreChain's own PQC key registration transaction is classically signed (the chain's
rule), and SIWQ sign-in carries a classical signature alongside the ML-DSA-87 one. The hybrid's X25519 half
gives no post-quantum protection on its own. API traffic uses ordinary TLS, but only ciphertext and public
data cross it.

## 7. A committee member leaks and frames a centre (the known limit)

**Attack.** An examiner or the board leaks a paper and makes it look as if a centre leaked it.

**What the canary does.** Each centre's copy differs in question order, option order and wording (≥ 20
fingerprint bits between any two copies, typically 45–60). A leaked excerpt is matched against every
copy's fingerprint and names the copy it came from, even after shuffling and typos; with too little left,
or a tie, it names nobody ([`detect.test.ts`](../packages/core/test/detect.test.ts): ≥ 95% correct from 3
random questions over 1,000 trials; "a tie names nobody"; beat 6 lets a juror try).

**What it doesn't prove.** The committee bundle (exam secret, paper, every fingerprint table) is sealed to
the three examiners and the board, because they set the paper. Any of them can render **any** centre's
copy. So "traced to Centre B" means **Centre B or the committee**, and the app says so. The master copy has
its own fingerprint, so a leak of the master points at the committee. Canary attribution protects the
**distribution chain**, not the committee, and it is a lead, not proof of who leaked.

## 8. Metadata that stays public

Public on chain, forever: the exam id, board and examiner addresses, start time, each centre's id,
commitment and ciphertext hash; every team change (epoch, members hash, the board's address); who released
which centre and when, at which epoch; the number of scripts, each script's pseudonym hash and ciphertext
hash; the marks Merkle root; every transaction's sender (the relayer), gas and size. Held by the API:
ciphertexts and envelopes (sizes visible to it), recipient cards (public by design), the board's sealed
state.

Not public: the paper text, keys and shares, scripts, individual marks, and which candidate is behind each
pseudonym (the identity map is sealed to the board).

## 9. QoreSeal is version 0.1.0

QoreSeal (`@qorechain/qoreseal` 0.1.0) is pre-audit, and its envelopes are not signed. What Paper Trail adds
around it: every envelope uses a purpose string and associated data that bind it to its exam, centre,
epoch or pseudonym (`purpose` + `aad` in [`split.ts`](../packages/core/src/split.ts),
[`release.ts`](../packages/core/src/release.ts), [`scripts.ts`](../packages/core/src/scripts.ts)); the hash
of each release blob is part of the examiner's ML-DSA-87-signed release; recipient lists are checked
against the chain (§4); an edited recipient list won't open
([`messages.test.ts`](../packages/core/test/messages.test.ts)). None of this replaces an audit of QoreSeal
itself. Testnet only; no real exams, keys or money.
