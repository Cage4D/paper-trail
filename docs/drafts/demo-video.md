<!-- DRAFT shot list and script for a 2–3 minute demo video. Not published. -->
# Demo video: shot list and script (target 2:40)

Record at 1280×800 or larger, light theme, browser zoom 100%. Start a fresh demo just before recording
(it takes ~3 s to start; the countdown then runs ~2 minutes, so either record in one take and narrate
the canary diff during the wait, or cut the wait). Check the relayer has funds first (see the
pre-judging checklist).

| # | Time | Screen | Voice-over |
|---|---|---|---|
| 1 | 0:00–0:15 | Landing page, hero | "Exam papers leak, and when they do, nobody can tell where from. Paper Trail is a post-quantum chain of custody for exam papers, on QoreChain." |
| 2 | 0:15–0:25 | Click "Start the 3-minute demo"; beat 1 fills in live | "One click sets up a real exam on QoreChain testnet: two exam centres, each getting its own locked copy. These are real transactions." |
| 3 | 0:25–0:45 | Scroll the two copies; point at a purple tag and a yellow word; the sticky note | "Every centre's copy is slightly different: questions move, answers reshuffle, wording changes. Those hidden differences are how a leak names its source." |
| 4 | 0:45–0:55 | Beat 2: "Release as Examiner 1 now" → red refusal | "Try to open it early, and the blockchain itself says no. Nothing is sent." |
| 5 | 0:55–1:15 | Countdown hits zero; bot releases; click "Use my key" | "At the start time, Examiner 1 uses their key. One key isn't enough: I use mine as Examiner 2. Two of three keys unlock Centre A's paper, and only for Centre A's staff." |
| 6 | 1:15–1:25 | Beat 4: "Authentic" verdict and the paper | "The invigilator opens it, and the app checks it's exactly the paper that was set, against the code recorded on the blockchain." |
| 7 | 1:25–1:45 | Beat 5: remove A2, scripts, A2's red rows | "Remove a member of staff and they're locked out of everything sent afterwards: the team's new key, the candidates' answers. They keep only what they already had, and we say so." |
| 8 | 1:45–2:00 | Beat 6: leak → "Traced to Centre B" | "Now someone leaks three questions online, typos and all. Paper Trail traces it to Centre B's copy." |
| 9 | 2:00–2:15 | Audit trail page | "Every step is signed with a quantum-safe ML-DSA-87 signature, checked by the QoreChain contract, and on public record." |
| 10 | 2:15–2:35 | Two browsers side by side on /try. Left (A): step 2, make a key, show it's registered (both keys "registered on QoreChain"). Right (B): step 1, paste A's qor1 address → green "registered" row → Download message.ptseal. Left: step 3, drop the file → "Opened with your key". | "And it runs on the client. Here my browser has its own registered quantum-safe key. A second browser checks my address on QoreChain, locks a message for it with ML-KEM-1024, and only my browser can open it." |
| 11 | 2:35–2:40 | Landing, "Built on QoreChain" badge | "Paper Trail. Testnet only, open source, links below." |

## Things to show on screen (captions)

- "DEMO — testnet only" bar (keep it visible).
- An explorer link opening on explore.qore.network (beat 1 or the audit trail).
- The health chip "Testnet live".

## Honesty checks for the voice-over

- Don't say "trustless". Say "our server can't read papers or fake actions".
- In the demo the server plays the other roles with demo keys; say "bots play the other roles".
