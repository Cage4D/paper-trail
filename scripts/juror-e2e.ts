/**
 * pnpm juror:e2e — juror key mode, headless, against a running API (JUROR_KEY_MODE=true) and the live
 * qorechain-diana chain. It plays the juror exactly as the browser does, with the same code
 * (apps/web/src/lib/jurorFlow.ts) and the same relay:
 *   1. make a role key here (it never leaves this process; nothing secret is printed or written),
 *   2. POST /demo/juror/fund (the relayer's capped drip), wait for the QOR,
 *   3. register its ML-DSA-87 + ML-KEM-1024 keys with ensureRoleOnChain through the API's /chain relay,
 *      and wait until roleStatus shows both,
 *   4. POST /demo/start with its recipient card as Examiner 2,
 *   5. try to release early (TOO_EARLY), wait for the start time, let the bot Examiner 1 release,
 *      then release as Examiner 2: SIWQ, open the share, verify the invigilators on chain, re-seal,
 *      sign Release with ML-DSA-87, post to the relay-only endpoint,
 *   6. check a second release is ALREADY_RELEASED and Invigilator A1 opens an authentic copy.
 * Writes scripts/out/juror-e2e.json (public data only: addresses, tx hashes, timings).
 */
import { writeFileSync } from "node:fs";
// the built core (pnpm -r build), the same build the web app and its worker use
import * as core from "../packages/core/dist/index.js";
import { jurorExaminer2, jurorRelease, signInWithKey, type JurorEnv } from "../apps/web/src/lib/jurorFlow.js";
import { EVM_RPC, EXPLORER, REST } from "./lib/chain.js";

const API = (process.env.API_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const CONTRACT = (process.env.PAPERTRAIL_ADDRESS ?? "0xbe6b208Bc8990a68740053Dad68624914812cf8F") as `0x${string}`;
const t0 = Date.now();
const el = () => ((Date.now() - t0) / 1000).toFixed(1);
const steps: { what: string; at: string; result: string; txs?: string[] }[] = [];
const txs: Record<string, string> = {};
const note = (what: string, result: string, tx?: Record<string, string | null | undefined>) => {
  const list = Object.entries(tx ?? {}).filter((e): e is [string, string] => !!e[1]);
  for (const [k, v] of list) txs[k] = v;
  steps.push({ what, at: `${el()}s`, result, ...(list.length ? { txs: list.map(([, v]) => v) } : {}) });
  console.log(`[${el().padStart(6)}s] ${what}: ${result}${list.length ? `  ${list.map(([k, v]) => `${k}=${v}`).join(" ")}` : ""}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`${API}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}
async function balanceQor(evm: string) {
  const r = await fetch(EVM_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [evm, "latest"] }) });
  return Number(BigInt((await r.json()).result ?? "0x0")) / 1e18;
}

// the browser's relay for the native lane (QoreChain REST/RPC have no CORS headers)
const RELAY = { rest: `${API}/chain/rest`, rpc: `${API}/chain/rpc` };
const env: JurorEnv = { api: API, evmRpc: EVM_RPC, rest: REST, contract: CONTRACT, chainId: 9800, kemFetch: core.kemFetchViaEvmRpc(EVM_RPC) };

const mode = await call("GET", "/demo/juror/mode");
if (!mode.enabled) throw new Error("juror key mode is off on this API (set JUROR_KEY_MODE=true)");

// 1. the juror's key, made here as the browser's worker makes it
const key = core.createRoleKey();
note("juror key made locally", `${key.address} (${key.evm})`);

// 2. the drip
const fund = await call("POST", "/demo/juror/fund", { address: key.address });
note("relayer drip", `${fund.qor} QOR`, { fund: fund.txHash });
for (let i = 0; (await balanceQor(key.evm)) < 0.2; i++) {
  if (i > 30) throw new Error("the drip did not arrive within ~60 s");
  await sleep(2000);
}
note("balance", `${(await balanceQor(key.evm)).toFixed(4)} QOR`);

// 3. register both keys through the relay, as the browser does
const reg = await core.ensureRoleOnChain(key, RELAY);
note("registered keys (signed here, relayed unchanged)", `pqc ${reg.status.pqc}, kem ${reg.status.kem}`, { registerPqc: reg.pqcTx, registerKem: reg.kemTx });
let status = reg.status;
for (let i = 0; !(status.pqc === "registered" && status.kem === "registered"); i++) {
  if (i > 30) throw new Error(`roleStatus never showed both keys registered: ${JSON.stringify(status)}`);
  await sleep(2000);
  status = await core.roleStatus(key, { rest: RELAY.rest });
}
note("roleStatus", "ML-DSA-87 and ML-KEM-1024 both registered");

// 4. the demo, with the juror as Examiner 2
const s = await call("POST", "/demo/start", { examiner2: jurorExaminer2(core, key) });
if (s.examiner2?.mode !== "juror" || s.examiner2.roleAddress !== key.address) throw new Error(`not started in juror mode: ${JSON.stringify(s.examiner2)}`);
note("demo started", `exam ${s.examId.slice(0, 10)}…, Examiner 2 = ${key.address}`);
let v;
for (let i = 0; ; i++) {
  v = await call("GET", `/demo/${s.demoId}`);
  const set = v.steps.find((x: { name: string }) => x.name === "set");
  if (set) {
    if (!set.ok) throw new Error(`setup failed: ${set.summary}`);
    break;
  }
  if (i > 60) throw new Error("setup took over 3 minutes");
  await sleep(3000);
}
const setTxs = v.steps.filter((x: { name: string }) => x.name.startsWith("set:")).map((x: { name: string; txs: string[] }) => [x.name.slice(4), x.txs[0]]);
note("beat 1: exam set with share 2 sealed to the juror key", `${setTxs.length} txs`, Object.fromEntries(setTxs));
if (v.exam.examiners[1] !== key.evm.toLowerCase()) throw new Error("examiner 2 on chain is not the juror key");

// 5. early release, then the real one
const token = await signInWithKey(core, env, key);
note("SIWQ sign-in with the juror key", "session issued");
if (v.startsInSeconds > 8) {
  const early = await jurorRelease(core, env, key, { demoId: s.demoId, examId: s.examId, centreId: s.centres.A, token });
  if (early.result.ok || early.result.error.code !== "TOO_EARLY") throw new Error(`early release not refused: ${JSON.stringify(early.result)}`);
  note("beat 2: juror's early release", `refused by the contract (real simulation): ${early.result.error.message}`);
}
for (;;) {
  v = await call("GET", `/demo/${s.demoId}`);
  if (v.startsInSeconds <= 0) break;
  await sleep(Math.min(5000, v.startsInSeconds * 1000 + 1500));
}
let r1;
for (let i = 0; ; i++) {
  r1 = await call("POST", `/demo/${s.demoId}/act`, { as: "examiner1", action: "release" });
  if (r1.ok || i > 6) break;
  await sleep(3000);
}
if (!r1.ok) throw new Error(`examiner1 release failed: ${JSON.stringify(r1)}`);
note("beat 3: Examiner 1 (bot) releases centre A", `${r1.count} of 2`, { releaseExaminer1: r1.txHash });
let out;
for (let i = 0; ; i++) {
  out = await jurorRelease(core, env, key, { demoId: s.demoId, examId: s.examId, centreId: s.centres.A, token });
  if (out.result.ok || i > 6) break; // the chain clock can trail by a block or two
  await sleep(3000);
}
if (!out.result.ok || !out.result.released) throw new Error(`juror release failed: ${JSON.stringify(out.result)}`);
note(
  "beat 3: juror releases as Examiner 2 (signed here with ML-DSA-87, relayed unchanged)",
  `2 of 2 → Released; ${out.proof.signatureBytes}-byte signature over ${out.proof.digest.slice(0, 12)}…, nonce ${out.proof.nonce}, sealed to ${out.proof.invigilators} verified invigilator(s) at epoch ${out.proof.epoch}`,
  { releaseJuror: out.result.txHash },
);

// 6. edge cases and the payoff
try {
  await jurorRelease(core, env, key, { demoId: s.demoId, examId: s.examId, centreId: s.centres.A, token });
  throw new Error("a second release was not refused");
} catch (e) {
  const code = (e as { code?: string }).code;
  if (code !== "ALREADY_RELEASED") throw e;
  note("second release attempt", "ALREADY_RELEASED");
}
const o = await call("POST", `/demo/${s.demoId}/act`, { as: "invigilatorA1", action: "open" });
if (!o.authentic) throw new Error("A1 could not open an authentic copy");
note("beat 4: Invigilator A1 opens centre A", "Authentic ✓ (one of the two shares was the juror's)");

const total = (Date.now() - t0) / 1000;
const record = {
  api: API, contract: CONTRACT, explorer: EXPLORER, ranAt: new Date().toISOString(), demoId: s.demoId, examId: s.examId, centres: s.centres,
  juror: { address: key.address, evm: key.evm }, totalSeconds: total, txs, explorerLinks: Object.fromEntries(Object.entries(txs).map(([k, t]) => [k, `${EXPLORER}/tx/${t.startsWith("0x") ? t : t.toUpperCase()}`])), steps,
};
writeFileSync(new URL("./out/juror-e2e.json", import.meta.url), JSON.stringify(record, null, 2) + "\n");
console.log(`juror e2e passed in ${total.toFixed(1)} s`);
