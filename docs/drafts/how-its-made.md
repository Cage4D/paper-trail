<!-- DRAFT for the project page. Not published. Edit freely. -->
# How it's made

**Paper Trail is a post-quantum chain of custody for exam papers, built on QoreChain testnet.**
Exam papers leak. Paper Trail locks each exam centre's copy until the start time, needs two of three
examiners to unlock it, and makes every copy slightly different, so a leaked copy gives away where it
came from.

## The pieces

- **A smart contract on QoreChain's EVM lane** (`PaperTrail.sol`, chain id 9800). Every action (set an
  exam, change a centre's team, release a key, hand in a script, publish marks) is signed with an
  **ML-DSA-87** key and checked on chain with QoreChain's `pqcVerify` precompile. The contract refuses
  any release before the start time, and records who did what, and when, in public.
- **A crypto core in TypeScript** (`packages/core`) built only on the official QoreChain kits
  (QoreSeal, QoreSign, PQC, SDK). It encrypts each centre's copy, splits the key 2-of-3 between the
  examiners, and seals everything with **QoreSeal (ML-KEM-1024 + X25519)**: shares to examiners, the
  unlocked paper to the centre's current invigilators, answer scripts to the markers. Before it locks
  anything for someone, it checks their keys against QoreChain itself, not against our server.
- **An API and relayer** (NestJS on Vercel) that stores only locked files and hashes. It can't read a
  paper, and it can't fake an action: it only relays transactions that were already signed.
- **A web app** (React) with a 3-minute live demo, a public audit trail, tools to verify a paper and
  check a mark, and a page that runs the encryption entirely in your own browser.

## QoreChain features we use

- Registered **ML-DSA-87** and **ML-KEM-1024** keys for every role (PQC and KEM registries).
- The **`pqcVerify`** and **`pqcKeyStatus`** precompiles, called from the contract on every action.
- **QoreSeal** sealing and **epoch groups**: remove someone from a centre's team and they can't open
  anything sent afterwards.
- The **EVM authorisation window**, narrowed to our contract, so the relayer can only spend on Paper
  Trail.
- **QoreX**: an optional binding of a role key to the user's wallet address, recorded on chain.

## What makes it different

- **Canary copies.** Each centre's copy reorders the questions, shuffles the answers and flips wording
  choices. Paste a leaked excerpt and Paper Trail names the centre whose copy it came from (or the
  exam board and examiners, who hold every copy; it says so).
- **Two keys to open, and not before the start time.** The blockchain enforces both.
- **Blind marking you can check.** Markers see a code name, never the candidate. Marks are published as
  one code on the blockchain, and each candidate can prove their own mark in their browser.

## Honest limits

The live demo uses demo keys held by our server so you can try it without a wallet; real users would
hold their own keys and run the same code in their browser (try that on the "Try encryption" page).
The exam board runs the centre teams, so it can read what's sent to them, but it can never unlock a
paper without two examiners. QoreSeal is 0.1.0 and hasn't had an outside review yet. Testnet only.

## Built with

QoreChain kits (`@qorechain/qoreseal`, `qoresign`, `pqc`, `sdk`, `evm`, `react`, `qorex-types`),
Foundry, NestJS, Prisma, React, Vite, viem. Built with an AI coding agent; see `AI_USAGE.md`.
