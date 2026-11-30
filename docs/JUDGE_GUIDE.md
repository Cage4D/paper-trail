# Judge guide (one page)

Paper Trail is a post-quantum chain of custody for exam papers on QoreChain testnet (`qorechain-diana`,
EVM chain 9800). Each exam centre gets its own encrypted, slightly different copy of the paper; two of
three examiners must release it, and only after the start time; every step is signed with ML-DSA-87 and
checked on chain.

## The three links

| What | Link |
|---|---|
| Live app | https://paper-trail-web-nu.vercel.app |
| API health (indexer lag, relayer balance, EVM window) | https://paper-trail-api.vercel.app/health |
| Explorer: the PaperTrail contract | https://explore.qore.network/address/0xbe6b208Bc8990a68740053Dad68624914812cf8F |

## What to click, in order (about 3 minutes; the first 90 seconds are a countdown to the start time)

No wallet, keys or funds needed. Every on-chain step is a real testnet transaction with an explorer link.

| # | Click | What it proves | Rubric |
|---|---|---|---|
| 1 | **Start the 3-minute demo** (landing page). Beat 1, *Set the exam*, fills in live: six transactions (about 40 s). Read the canary diff while the countdown runs. | The exam, both centres' copies (only their hashes and ciphertexts) and the invigilator and marker teams are recorded on chain, each action signed with the board's ML-DSA-87 key and checked by the `pqcVerify` precompile. The two centres' copies really differ (question order, option order, wording). | QoreChain usage, works as described, originality |
| 2 | Beat 2, **Release as Examiner 1 now**, before the countdown ends. | The contract refuses: `TooEarly`, in a real simulation on chain. Nothing is sent. | Works as described, PQ security |
| 3 | At 00:00 the Examiner 1 bot releases; then **Use my key: release as Examiner 2**. | Two separate signed releases (`ShareReleased` ×2) unlock Centre A (`Released`). One key alone can't. | Works as described, QoreChain usage |
| 4 | Beat 4, **Open as Invigilator A1**, then **Check it yourself**. | The paper opens only for Centre A's current invigilators, and its SHA3-256 matches the commitment recorded on chain (the `/verify` page re-reads it from the contract). | PQ correctness (ML-KEM-1024 sealing), works as described |
| 5 | Beat 5: **Remove Invigilator A2**, **Candidates submit scripts**, **Try to open as A2**. | The team moves to version 2 on chain; six answer scripts are sealed to the markers; A2 is refused everything sent afterwards (`NOT_A_MEMBER`, `NOT_A_RECIPIENT`). | PQ correctness (QoreSeal epoch groups), originality |
| 6 | Beat 6, **Trace a leak**: edit the leaked text (or press *Add typos*, *Shuffle the questions*, *Drop a question*, *Retype it in lowercase*), then **Trace**. | The canary copy still names its centre after shuffling and typos; with too little of the paper left it says so instead of guessing. Shows the centre's on-chain team and tx links. | Originality, clarity |
| 7 | Beat 7, **Open the audit trail**. | Every event of this exam, read from the chain, with explorer links and the commitments to check a paper against. | QoreChain usage, clarity |

**Or play Examiner 2 with your own key** (about a minute longer): on the landing page, **Play Examiner 2
with your own key**. Choose a passphrase; your browser makes the key (the server never sees it), the
relayer sends it 0.3 testnet QOR, and your browser registers its ML-DSA-87 and ML-KEM-1024 keys on
QoreChain. Share 2 of the paper's key is then sealed to *your* key, and in beat 3 **Sign with my own key**
opens your share, re-seals it to Centre A's invigilators (checked against the chain in your browser) and
signs the release with your key; the server only relays it. Beat 3 shows the proof: your key's address,
the signature, and the transaction. If the drip's daily budget is used up, the page offers the plain demo.

Optional, 2 minutes: **Try encryption** in the menu (`/try`) runs the same crypto library in your browser: seal a
message to any registered `qor1` address (its ML-KEM-1024 key is read from the chain) and open it with a
key you make and register yourself.

## Check each claim on `explore.qore.network`

- **Signed actions checked on chain.** Open any tx link from beats 1, 3 or 5: it is a call to the
  PaperTrail contract whose calldata carries a 4,627-byte ML-DSA-87 signature, and its events
  (`ExamCreated`, `CentreSet`, `EpochChanged`, `ShareReleased`, `Released`, `ScriptSubmitted`) are the
  ones on the audit page. The contract verifies the signature with the `pqcVerify` precompile and the
  signer's registered key with `pqcKeyStatus` (`_auth` in
  [`PaperTrail.sol`](../packages/contracts/src/PaperTrail.sol#L278)).
- **Registered PQC keys.** The board and examiner addresses in the README each have an ML-DSA-87
  (PQC registry) and an ML-KEM-1024 (KEM registry) registration tx, listed in
  [`scripts/out/registrations.json`](../scripts/out/registrations.json).
- **The relayer pays, but can't forge.** Every EVM tx comes from the relayer
  (`qor12hsns22892r494chkmltpqkn3v7uve3nkej5k0`), which opens QoreChain's EVM authorisation window; the
  signature inside each call is the role holder's, not the relayer's.
- **Recorded runs with every tx hash:** the README section "Verify it yourself on chain".

## If something gets in the way

- **"The demo is limited to 5 runs per hour."** Starts are capped per IP (judges on one office network
  share it). Press **Open the last demo** in that message, or go to **Live demo → Continue your demo** in the menu. A
  finished demo stays readable: its audit trail is at `/exams/<examId>/audit`.
- **Beat 3 says "Waiting for the chain clock…"** at 00:00: chain time can trail the countdown by a block
  or two. It retries by itself for about 20 seconds.
- **A step takes up to a minute:** the relayer reopens its EVM authorisation window when it runs low.
  The page shows the elapsed time and never sends an action twice.
- **Reloading is safe** at any point: the page rebuilds its state from the server's log of the demo. With
  your own key, a reload locks the key again: beat 3 asks for your passphrase before releasing.
