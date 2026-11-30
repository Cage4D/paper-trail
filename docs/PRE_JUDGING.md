# Pre-judging checklist

Run through this before submitting (target 1 Dec) and again on the morning judging starts. Judges
spend ~3 minutes in judge mode; every run is real testnet transactions paid by the relayer.

## Funds and the EVM window

- [ ] **Top up the relayer.** It pays every EVM transaction. Address:
      `qor12hsns22892r494chkmltpqkn3v7uve3nkej5k0` (`0x55E13829472A8752d717B6feB082d38B3DC66633`).
      Faucet: https://dashboard.qorechain.io/faucet.
      - Measured 24 Nov: 2.62 QOR, then **topped up to 32.6 QOR**; about 31.6 QOR after funding two `/try` test keys (0.5 QOR each). A full judge run costs **about 0.4 QOR**; `/health` warns
        below **2 QOR**. Aim for **at least 10 QOR** before judging (~20 runs plus window reopens).
      - Measured 30 Nov: **28.7 QOR**.
      - **Juror key mode adds a drip budget** (only if `JUROR_KEY_MODE=true`): 0.3 QOR per new juror key,
        at most 40 a day (12 QOR/day), and the drip refuses when the relayer is below **5 QOR** (jurors then
        get the bot Examiner 2). With juror mode on, keep the relayer at **15 QOR or more**.
      - Check: `curl -s https://paper-trail-api.vercel.app/health | jq .relayerBalanceQor`
- [ ] **EVM window open shortly before judging.** A window lasts at most 17,280 blocks (~6.9 h) and
      50 transactions, so it can't be opened once for the whole judging period. The relayer reopens it
      by itself when it runs low (0.1 QOR each time), but the first action after it lapses then waits
      up to ~60 s. Open it by hand right before judging starts (and before recording the demo video):
      ```bash
      pnpm relayer:window status
      pnpm relayer:window open
      ```
      Never run `open` while transactions are in flight (it advances the relayer's nonce). Measured
      24 Nov: the window had lapsed (`remainingBlocks: 0`). Check that a window's 5 QOR cap is
      compatible with the relayer's balance when you open it.

## Live checks

- [ ] `GET /health` shows `ok: true`, no `warnings`, DB and RPC ok, indexer lag a few blocks. `/health`
      catches the indexer up itself (as every audit, exam and demo read does) and adds a warning when the lag
      is still over **100 blocks** after that. Checked 30 Nov after the deploy: lag 3.
- [ ] One full judge-mode run on https://paper-trail-web-nu.vercel.app: start → refusal → two keys →
      Authentic → remove A2 → scripts → leak traced → audit trail. (~3 min, ~0.4 QOR.)
- [ ] Beat 6: the excerpt box is pre-filled from Centre B's copy; **Shuffle the questions** then **Trace**
      still says "Traced to Centre B"; deleting everything and typing unrelated text says "Not enough of the
      paper left to trace". `/demo/:id/trace` sends no transaction.
- [ ] "Try encryption" (`/try`), the juror path (no setup needed for steps 1 and 3's refusal):
      1. Step 1 is prefilled with Marker 1's registered address: press **Check the addresses and
         lock**. Expect a green row "its recipient card matches its ML-DSA-87 key on QoreChain"
         ("card checked") and a `message.ptseal` to download or copy.
      2. Replace the address with a fresh, unregistered `qor1…`: expect "has no ML-KEM-1024 key
         registered on QoreChain".
      3. Step 2: make a key with a passphrase. Its balance and the faucet link appear. With ~0.25
         testnet QOR in it, **Register my keys on QoreChain** sends two transactions (0.2 QOR fees);
         both keys then show "registered on QoreChain".
      4. In a second browser, lock a message for that address (step 1), and open the file back in the
         first browser (step 3): "Opened with your key". The second browser's own key gets
         `NOT_A_RECIPIENT`.
      Steps 3–4 were run live on 24 Nov with two browser-made test keys funded from the relayer
      (0.5 QOR each).
- [ ] The API's chain relay answers: `curl -s -X POST -H 'Content-Type: application/json' https://paper-trail-api.vercel.app/chain/rpc -d '{"jsonrpc":"2.0","id":1,"method":"status"}'`
- [ ] Verify a paper: from judge mode, beat 4 → "Check it yourself" → "Matches the on-chain commitment".
- [ ] The keepalive GitHub Action (`.github/workflows/keepalive.yml`, every 5 min through 16 Dec) is
      enabled and green. Until 29 Nov every scheduled run was *skipped* (it waited for an `API_URL` repo
      variable that was never set); it now defaults to the deployed URL. GitHub runs `*/5` schedules only
      every few hours in practice, so it is a backstop: reads and `/health` keep the indexer current. With a
      `CRON_SECRET` repo secret it also reconciles pending relays via `/internal/index`.
- [ ] `CORS_ORIGIN` on the API includes the web app's origin
      (`http://localhost:5173,https://paper-trail-web-nu.vercel.app`).

## Juror key mode (flag: on in production since 30 Nov)

"Play Examiner 2 with your own key": the juror's key is made in their browser, registered on QoreChain, and
signs the release there; the server only relays it. Everything else stays the bot flow.

Switched on 30 Nov: `JUROR_KEY_MODE=true` on `paper-trail-api` (production) and the web built with
`VITE_JUROR_KEY_MODE=true`. Checked the same day with a headless browser against the production site:
key made in the browser → drip → registration → demo (countdown 88 s) → reload → passphrase → release
signed in the browser → Authentic ✓, no console errors.

- **Switch on:** API env `JUROR_KEY_MODE=true` (Vercel `paper-trail-api`, then redeploy) **and** web
  `VITE_JUROR_KEY_MODE=true` at build time (then build and deploy `paper-trail-web`). The web button only
  appears when both are on (`GET /demo/juror/mode` → `{ "enabled": true }`).
- **Switch off:** unset `JUROR_KEY_MODE` and redeploy the API. Every juror endpoint then answers
  `JUROR_UNAVAILABLE` and the page offers the bot demo; the bot flow is unchanged either way.
- **Check before switching on:** `API_URL=http://localhost:3000 pnpm juror:e2e` against a local API with
  `JUROR_KEY_MODE=true` (live chain; ~0.3 QOR drip + ~0.4 QOR demo). Recorded run:
  `scripts/out/juror-e2e.json` (29 Nov, 165 s). Then click through `/demo/juror` once in a real browser.
- **Endpoints and limits:**

  | Endpoint | Limits |
  |---|---|
  | `GET /demo/juror/mode` | none |
  | `POST /demo/juror/fund { address }` | 0.3 QOR to a brand-new key only (no balance, no PQC/KEM key), once per address, 3 per IP per hour, 40 per 24 h, refused under 5 QOR relayer balance; each drip logged and stored (`JurorDrip`) |
  | `POST /demo/start { examiner2: { address, recipientCard } }` | the card must verify against the keys registered on chain; same 5 per hour per IP as every start |
  | `POST /demo/:id/juror/release` | SIWQ session of the juror's key; the same checks as any examiner's release, then relayed unchanged |

## Other new endpoints

| Endpoint | What | Limits |
|---|---|---|
| `POST /demo/:id/trace { text }` | Traces the juror's edited leak (beat 6); no transaction | ≤ 20 kB of UTF-8, 60 per 10 min per IP |

## Limits to keep in mind

- `/demo/start` is limited to **5 per hour per IP**. Judges behind one office network share that
  budget; the error message offers "Open the last demo".
- Vercel Hobby keeps runtime logs for only about an hour: if something goes wrong, check the logs
  straight away.
- Testnet only. Nothing here should ever use mainnet funds.

## Submission

- [ ] README "Encrypted Apps requirements" section is current; `AI_USAGE.md` at the repo root.
- [ ] Project page: "How it's made" (draft in [`docs/SUBMISSION.md`](SUBMISSION.md)), the 5 addresses from
      the README, the live URL, the repo.
- [ ] Judges' entry point: [`docs/JUDGE_GUIDE.md`](JUDGE_GUIDE.md); threat model: [`docs/THREAT_MODEL.md`](THREAT_MODEL.md).
- [ ] Demo video (shot list in `docs/drafts/demo-video.md`).
