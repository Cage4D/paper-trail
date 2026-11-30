<!-- Draft of the submission's "How it's made" text, for pasting into the Fest form. Not published by itself. -->
# How it's made

**Paper Trail is a post-quantum chain of custody for exam papers, built on QoreChain testnet
(`qorechain-diana`).** Exam papers leak. Paper Trail locks each exam centre's copy until the start time,
needs two of three examiners to unlock it, and makes every copy slightly different, so a leaked copy gives
away where it came from. Every step is signed with ML-DSA-87 and checked on chain.

Live app: https://paper-trail-web-nu.vercel.app · Repo: https://github.com/Cage4D/paper-trail ·
Start here: `docs/JUDGE_GUIDE.md`

## Architecture

- **A smart contract on QoreChain's EVM lane** (`PaperTrail.sol`, chain id 9800). Every action (create an
  exam, set a centre's copy, change a centre's team, release a key share, hand in a script, publish marks,
  bind an identity) carries an **ML-DSA-87** signature by the role holder over a domain-separated digest.
  The contract checks the signer's registered key with the **`pqcKeyStatus`** precompile and the
  signature with **`pqcVerify`**, bumps a per-signer nonce, refuses any release before the start time, and
  emits a public event for each step.
- **A crypto core in TypeScript** (`packages/core`), built only on the official QoreChain kits. It
  encrypts each centre's copy with AES-256-GCM, splits the key 2-of-3 between the examiners, and seals
  everything with **QoreSeal (ML-KEM-1024 + X25519)**: key shares to examiners, a released share to the
  centre's current invigilators, answer scripts to the markers. Centre and marker teams are **QoreSeal
  epoch groups**. Before sealing to anyone, a client rebuilds the recipient list from the chain (the
  board-signed member list and each member's on-chain keys), not from our server. The same library runs in
  Node and in the browser (in a Web Worker).
- **An API and relayer** (NestJS + Prisma on Vercel, Postgres). It stores only ciphertexts, sealed
  envelopes and hashes, and relays signed actions: it checks each signature with `pqcVerify` before paying
  gas and submits the call unchanged. It indexes the contract's events for the audit trail.
- **A web app** (React + Vite): a 3-minute live demo with a scripted exam (judge mode), a public audit
  trail, tools to verify a paper against its on-chain commitment and to check a mark against the on-chain
  Merkle root, a leak tracer you can try to fool, and a page that runs the encryption in your own browser.

## QoreChain kits and network features used

- **Kits:** `@qorechain/qoreseal` (sealing, recipient cards, epoch groups), `@qorechain/qoresign`
  (ML-DSA-87 key derivation, hybrid signing, Sign In With QoreChain), `@qorechain/pqc` (SHAKE/SHA3,
  ML-DSA, ML-KEM), `@qorechain/sdk` (native lane, PQC registration), `@qorechain/evm` (precompile ABIs,
  EVM window), `@qorechain/react` (`PqcStatusBadge`), `@qorechain/qorex-types`; the
  `create-qorechain-dapp` Foundry template.
- **Network features, all verifiable from the five listed addresses:** ML-DSA-87 and ML-KEM-1024 key
  registration for every role; the `pqcVerify` and `pqcKeyStatus` precompiles, called from the contract on
  every action; the EVM authorisation window (opened by the relayer, narrowed to the contract); hybrid
  (secp256k1 + ML-DSA-87) native transactions; QoreSeal and the KEM registry; Sign In With QoreChain.

## What makes it different

- **Canary copies.** Each centre's copy reorders the questions, shuffles the answers and flips wording
  choices. Paste a leaked excerpt, edit it to hide its source, and Paper Trail still names the copy it came
  from (or says there's not enough left to tell). It names "the centre or the committee", since the exam
  board and examiners hold every copy; it says so.
- **Two keys to open, and not before the start time.** The contract enforces both; the early attempt is
  refused live in the demo.
- **Play an examiner with your own key.** In the live demo you can be Examiner 2 with a key made in your
  own browser: it is registered on QoreChain, your share of the paper's key is sealed to it, and your
  browser signs the release with ML-DSA-87. The server never sees that key; it only relays the signed
  release, and the contract checks it.
- **Revocation that sticks.** Remove an invigilator and they can't open anything sent afterwards.
- **Blind marking you can check.** Markers see a code name, never the candidate; each candidate proves
  their own mark in the browser against the root published on chain.

## What was hard

- **Browsers can't talk to QoreChain's native endpoints.** The REST and Tendermint RPC endpoints send no
  CORS headers. Reads for sealing (a recipient's ML-KEM-1024 and ML-DSA-87 keys) go to the EVM JSON-RPC
  instead, which allows browsers (`qor_getKEMKey`, `qor_getPQCKeyStatus`), answered in the REST shape the
  kits expect. Broadcasting goes through a small relay on our API that forwards only allowlisted reads and
  transactions the browser has already signed, byte for byte.
- **Registering a KEM key from a browser.** Registration is a native-lane transaction, so the browser
  needs the SDK's signer and cosmjs: we load them lazily in a Web Worker and keep the key there, stored
  only as an Argon2id + AES-256-GCM blob. The PQC key registration is classically signed while the KEM
  registration is hybrid, each costs a 0.1 QOR fee, and a second PQC registration is refused after the
  fee is charged, so registration reads the chain status first and is idempotent.
- **The EVM authorisation window.** Every EVM transaction needs a registered ML-DSA-87 key and a live
  window, opened by a hybrid-signed native message. A window lasts at most 17,280 blocks (about 6.9 hours)
  and opening one advances the account's nonce. On serverless hosting nothing runs in the background, so
  the relayer reopens the window lazily before a relay when it runs low, under a database lock, narrowed
  to our contract with a spending cap; the first action after a lapse waits for it.
- **The chain clock at the countdown edge.** The contract compares the start time with block time, which
  can trail the wall clock by a block or two (blocks are about 1.4 s). A release pressed exactly at 00:00
  can still be refused `TooEarly` in simulation, so the app retries every 3 seconds for about 20 seconds
  and says "Waiting for the chain clock".
- **Getting the signature format right.** `pqcVerify` checks pure ML-DSA-87 with an empty context over
  the exact message bytes; a context string or a pre-hash fails. We sign the 32-byte digest itself and
  share test vectors between Solidity and TypeScript so both compute it byte for byte.
- **QoreX can't sign arbitrary messages yet,** so each role has an app key that signs actions and the
  SIWQ sign-in; a QoreX address can be bound to it on chain with a self-transfer.

## Honest limits

The plain demo uses demo keys held by our server so you can try it without a wallet; it runs the same
client code and every action still passes the same on-chain checks. With "Play Examiner 2 with your own
key", Examiner 2's key never reaches the server; every other role is still a demo key the server holds. The exam board runs the centre teams,
so it can read what is sent to them, but it can never unlock a paper without two examiners. Canary
attribution protects the distribution chain, not the committee. Metadata (who, when, sizes) is public on
chain. QoreSeal is 0.1.0 and hasn't had an outside review. Testnet only. Details: `docs/THREAT_MODEL.md`.

## Contract and testnet accounts (`qorechain-diana`, EVM chain 9800)

| Role | qor1 | 0x |
|---|---|---|
| PaperTrail v2 contract | `qor1he4jpz7gny9xsaqq20dddp3yj9yp9nu0pxscg9` | `0xbe6b208Bc8990a68740053Dad68624914812cf8F` |
| Relayer (EVM window, pays every EVM tx) | `qor12hsns22892r494chkmltpqkn3v7uve3nkej5k0` | `0x55E13829472A8752d717B6feB082d38B3DC66633` |
| Exam board (demo) | `qor1z4hxgg20j88q9x2exfgp8u3zduy45yum60fja3` | `0x156e64214f91CE029959325013f2226f095A139B` |
| Examiner 1 (demo) | `qor1fu27dps85sltca52uvwx42gu63wp39jvtn36ny` | `0x4f15E68607A43Ebc768AE31c6aA91Cd45C18964C` |
| Examiner 2 (demo) | `qor1xjk8t2zzvrh07yptxfju8w3zgw954vp3ezm47c` | `0x34ac75a84260eefF102B3265C3bA22438b4ab031` |

Contract deploy: https://explore.qore.network/tx/0x5bdf9effc8834e32ed41881fb2eb58f78a49cb247bb82dc86e7938ec3fa72a15

## Built with

QoreChain kits (above), Foundry, NestJS, Prisma, React, Vite, viem, `shamir-secret-sharing`, noble
hashes and ciphers. Built with an AI coding agent; see `AI_USAGE.md`.
