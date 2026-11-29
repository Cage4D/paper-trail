# PaperTrail contracts

`PaperTrail.sol`, the signature-authorised contract behind Paper Trail, as a
[Foundry](https://getfoundry.sh) project for the QoreChain EVM: the contract,
its tests (with a mock of the `pqcVerify` / `pqcKeyStatus` precompiles), the
digest vectors shared with `packages/core`, and a small helper that opens the
EVM authorisation window a deployer needs. Every function is described in
[`PAPERTRAIL.md`](PAPERTRAIL.md).

| Network | EVM chain id | RPC (named in `foundry.toml`) |
| --- | --- | --- |
| Testnet (`qorechain-diana`) | 9800 | `qorechain_testnet` = `https://evm-testnet.qore.host` |
| Mainnet (`qorechain-vladi`) | 9801 | `qorechain` = `https://evm.qore.host` |

## Prerequisites

- Foundry (`forge`), installed with `foundryup`.
- Node.js 20 or later and a package manager, for the window helper.
- A funded account on the network you deploy to.

## Setup

```sh
pnpm install          # the window helper's dependencies
pnpm forge-std        # forge install foundry-rs/forge-std --no-git
cp .env.example .env  # the scaffolder already did this
```

Put the deployer's key in `.env` (`PRIVATE_KEY`). Never commit `.env`.

## Build and test

```sh
forge build
forge test
```

Tests run on Foundry's local EVM and need no network.

## Before you deploy: open an EVM window

QoreChain admits an EVM transaction only when the sender has:

1. a registered **ML-DSA-87** key, and
2. a live **EVM authorisation window**.

Both are set up on QoreChain's native lane with messages signed with the
post-quantum key, so the secp256k1 key in `PRIVATE_KEY` can never authorise
spending on its own. A deploy from an account without them is refused, so do
this first:

```sh
pnpm window status     # account, PQC key, window
pnpm window register   # once per account: registers its ML-DSA-87 key
pnpm window open       # opens a window: 600 blocks, 5 transactions
```

With `QORE_MNEMONIC` set, the helper derives the account and its ML-DSA-87 key
from the mnemonic. Otherwise it uses `PRIVATE_KEY` for the account and a PQC
recovery code, `QORE_PQC_RECOVERY_CODE`, for the ML-DSA-87 key; it stops with a
message if the code is missing. Create a code once and put it in `.env`:

```sh
pnpm window recovery-code   # prints a new QRC1 code (generatePqcRecoveryCode)
```

Keep a copy of the code apart from the private key and keep using the same
one: a different code gives the account a different ML-DSA-87 key. If the
account already has a key registered by another wallet, open the window from
that wallet instead. An account registered with this helper before SDK 0.13.0
has a different key registered; `pnpm window status` then shows
"registered, but NOT this key". Rotate it to the recovery-code key with
`rotatePqcKeyMsg` (MsgRotatePQCKey), loading the old key with
`unifiedAccountFromSeed(seed, { legacySeedDerivation: true })` (see the
`@qorechain/sdk` README).

What to know about the window:

- It bounds the number of blocks, the number of EVM transactions, and the total
  they may spend: value **plus** the maximum fee (gas limit x fee cap) of each
  transaction. Foundry sets the fee cap near twice the base fee (a dry run on
  the testnet priced a deploy at 200 gwei), so `pnpm window open` sizes the
  window for transactions of up to 3,000,000 gas at 250 gwei. Set
  `QORE_WINDOW_MAX_UQOR` to choose the total yourself.
- `blocks` is a block count, not a duration.
- Opening a window is a native-lane transaction, and it **advances the
  account's nonce**. Open the window first, then deploy; Foundry reads the
  nonce when it broadcasts.
- Opening replaces any earlier window.

## Deploy

PaperTrail is deployed from the relayer account by the repo-root script, which
reads the build artifact from `out/`:

```sh
forge build
cd ../.. && pnpm deploy:papertrail
```

It refuses to redeploy when `scripts/out/deployment.json` already records a
deployment (pass `--force` to deploy again). The live v2 address is in the
repo README.

Fees: on both networks today `eth_gasPrice` answers 112.5 gwei (a 100 gwei
base fee plus a 12.5 gwei priority fee). Foundry's defaults pick this up.

Contract verification: Sourcify does not list chain ids 9800 and 9801 yet.

## Project layout

```
src/PaperTrail.sol            the contract
src/PaperTrailLib.sol         digest and payload-hash helpers
test/PaperTrail.t.sol         the spec's test matrix (plus bug-hunt cases)
test/PaperTrailBase.t.sol     shared fixtures
test/DigestVectors.t.sol      digests match packages/core byte for byte
test/mocks/MockPqc.sol        pqcVerify / pqcKeyStatus test double
test/vectors/                 the shared digest vectors
scripts/window.ts             the EVM window helper (pnpm window)
foundry.toml                  compiler settings and the named RPC endpoints
```
