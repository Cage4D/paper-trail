// Beat 6: the juror leaks the paper themselves. The excerpt starts as a noisy retyping of three
// questions of one centre's copy (simulated in this browser from the copy cached at demo start;
// the API's /leak if that cache is gone), the juror edits it by hand or with the one-click edits,
// and POST /demo/:id/trace says which copy it came from. Tracing is a committee job: the demo
// server opens the committee bundle with the DEMO board key (said in the technical details).
import { useEffect, useRef, useState } from 'react';
import canary from '../assets/stickers/canary.svg';
import { ApiError, api } from '../lib/api';
import type { DemoCache } from '../lib/demoCache';
import type { BeatState } from '../lib/demoState';
import { useElapsed } from '../lib/hooks';
import { LEAK_EDITS, questionCount } from '../lib/leakEdits';
import type { DemoRole, LeakResult, TraceResult } from '../lib/types';
import { ROLE_NAME } from '../lib/demoState';
import { Banner, Note } from './Banner';
import { Beat } from './Beat';
import { Button } from './Button';
import { Chip } from './Chip';
import { Field } from './Field';
import { Segmented } from './Segmented';
import { HashLink } from './HashLink';
import { Term } from './Term';
import { ConfidenceBar, OnChainDetails, Verdict } from './Verdict';

export const TRACE_MAX_BYTES = 20 * 1024;
/** Below this confidence a named copy is shown with a "weak evidence" note. */
export const WEAK_CONFIDENCE = 0.5;

type Centre = 'A' | 'B';
type Result = LeakResult['result'];

const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError('INTERNAL', 'Something went wrong on our side. Try again.'));
const byteLength = (t: string) => new TextEncoder().encode(t).length;

/** Three noisy questions of a centre's copy, made in this browser (no crypto: core's leak simulator only). */
async function simulateInBrowser(copyText: string): Promise<string> {
  const { simulateLeak } = await import('@paper-trail/core/leak-sim');
  return simulateLeak(copyText, 3, Math.floor(Math.random() * 0xffff) + 1);
}

export function BeatLeak({
  demoId,
  st,
  cache,
  fallback,
  onCache,
  onTraced,
}: {
  demoId: string;
  st: BeatState;
  cache: DemoCache;
  /** The last trace parsed from the server's step log (a fresh tab with no cache). */
  fallback: Result | null;
  onCache: (patch: Partial<DemoCache>) => void;
  /** After a trace: re-read the demo state (beat 6 becomes done). */
  onTraced: () => void;
}) {
  const [text, setText] = useState(cache.leakDraft?.text ?? '');
  const [from, setFrom] = useState<Centre>(cache.leakDraft?.from ?? 'B');
  const [busy, setBusy] = useState<'start' | 'trace' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const started = useRef(false);
  const elapsed = useElapsed(busy === 'trace');

  const keep = (t: string, c: Centre = from) => {
    setText(t);
    onCache({ leakDraft: { text: t, from: c } });
  };

  const startFrom = async (c: Centre) => {
    if (busy) return;
    setBusy('start');
    setError(null);
    setFrom(c);
    try {
      const copy = cache.start?.variants?.[c];
      if (copy) keep(await simulateInBrowser(copy), c);
      else {
        // no cached copy in this tab: ask the API for a simulated leak (it is traced as well)
        const r = await api<LeakResult>(`/demo/${demoId}/leak`, { method: 'POST', body: { centre: c } });
        keep(r.leakedExcerpt, c);
        onCache({ leaks: [...(cache.leaks ?? []), r], trace: { text: r.leakedExcerpt, result: r } });
        onTraced();
      }
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };

  // pre-fill once the beat opens: a leak of Centre B's copy
  useEffect(() => {
    if (st === 'pending' || started.current || text) return;
    started.current = true;
    void startFrom(from);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);

  const bytes = byteLength(text);
  const tooBig = bytes > TRACE_MAX_BYTES;
  const blank = !text.trim();

  const trace = async () => {
    if (busy || blank || tooBig) return;
    setBusy('trace');
    setError(null);
    try {
      const result = await api<TraceResult>(`/demo/${demoId}/trace`, { method: 'POST', body: { text }, timeoutMs: 60_000 });
      onCache({ trace: { text, result } });
      onTraced();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };

  if (st === 'pending') return <Beat n={6} state="pending" title="Trace a leak" line="You leak part of a centre's copy, change it however you like, and see whether it can still be traced." />;

  const last = cache.trace;
  const shown: TraceResult | null = last?.result ?? null;
  const result: Result | null = shown?.result ?? fallback;
  const stale = !!last && last.text !== text;
  const roleByAddress = (addr: string) => {
    const roles = cache.start?.roles;
    if (!roles) return null;
    const hit = (Object.keys(roles) as DemoRole[]).find((r) => roles[r].roleAddress === addr || roles[r].address.toLowerCase() === addr.toLowerCase());
    return hit ? ROLE_NAME[hit] : null;
  };
  const n = questionCount(text);

  return (
    <Beat n={6} state={st} title="Trace a leak" aside={st === 'done' ? <Chip status="leak">Traced</Chip> : <Chip status="pending">Next</Chip>}>
      <p className="pt-beat__lead">
        Now you're the leaker. Below are three questions from one centre's copy, retyped the way someone might post them online. Change the text however you like, by hand or with the buttons, then press <strong>Trace</strong>. Every centre's copy has its own{' '}
        <Term k="fingerprint">hidden differences</Term>, so whatever survives your edits can still give away which copy it came from.
      </p>

      <div className="pt-leaklab">
        <div className="pt-col" style={{ gap: 12 }}>
          <div className="pt-row" style={{ gap: 10 }}>
            <span className="pt-small pt-muted">Start from</span>
            <Segmented
              label="Start from a centre's copy"
              options={[
                { id: 'A', label: "Centre A's copy" },
                { id: 'B', label: "Centre B's copy" },
              ]}
              value={from}
              busy={busy === 'start' ? from : undefined}
              onChange={(c) => void startFrom(c)}
            />
          </div>
          <Field label="The leaked text" help={tooBig ? undefined : `${n} question${n === 1 ? '' : 's'} · ${(bytes / 1024).toFixed(1)} of 20 kB`} error={tooBig ? `That's ${(bytes / 1024).toFixed(1)} kB; the tracer takes at most 20 kB.` : undefined}>
            <textarea className="pt-input pt-leaklab__text" rows={14} spellCheck={false} value={text} placeholder={busy === 'start' ? 'Leaking a copy…' : 'Paste or type a leaked excerpt'} onChange={(e) => keep(e.target.value)} />
          </Field>
          <div className="pt-row" role="group" aria-label="Change the text" style={{ gap: 8, flexWrap: 'wrap' }}>
            {LEAK_EDITS.map((ed) => (
              <Button key={ed.id} size="sm" disabled={blank || !!busy} onClick={() => keep(ed.apply(text))}>
                {ed.label}
              </Button>
            ))}
          </div>
          <div>
            <Button variant="primary" size="lg" busy={busy === 'trace'} busyLabel={`Tracing… ${elapsed} s`} disabled={blank || tooBig || busy === 'start'} onClick={() => void trace()} className="pt-beat__cta">
              Trace
            </Button>
          </div>
          {error && (
            <Banner tone="error" action={error.retryable ? <Button size="sm" onClick={() => void trace()}>Try again</Button> : undefined}>
              {error.message}
            </Banner>
          )}
        </div>

        <div className="pt-col" style={{ gap: 14 }} aria-live="polite">
          {!result && <p className="pt-muted pt-small">Press Trace to see which copy this text came from.</p>}
          {result && stale && <Banner tone="info">You've changed the text since this trace. Press Trace again to check the new version.</Banner>}
          {result && <TraceVerdict result={result} />}
          {result && result.copy && <ConfidenceBar value={result.confidence} />}
          {result && result.copy && Number.isFinite(result.distanceToRunnerUp) && <p className="pt-muted pt-small">The next closest copy differs from this text in {result.distanceToRunnerUp} more place{result.distanceToRunnerUp === 1 ? '' : 's'}.</p>}
          {shown?.centre && (
            <dl className="pt-kv">
              {shown.centre.epoch !== undefined && (
                <>
                  <dt>Team version</dt>
                  <dd className="pt-mono">{shown.centre.epoch}</dd>
                </>
              )}
              {!!shown.centre.recipients?.length && (
                <>
                  <dt>Who received it</dt>
                  <dd className="pt-col" style={{ gap: 4 }}>
                    {shown.centre.recipients.map((r) => (
                      <span key={r.address} className="pt-row" style={{ gap: 8 }}>
                        <HashLink value={r.roleAddress || r.address} kind="address" small copy={false} />
                        {roleByAddress(r.roleAddress) ?? roleByAddress(r.address)}
                      </span>
                    ))}
                  </dd>
                </>
              )}
              {shown.centre.setTx && (
                <>
                  <dt>Copy recorded in</dt>
                  <dd>
                    <HashLink value={shown.centre.setTx} small copy={false} />
                  </dd>
                </>
              )}
              {shown.centre.epochTx && (
                <>
                  <dt>Team set up in</dt>
                  <dd>
                    <HashLink value={shown.centre.epochTx} small copy={false} />
                  </dd>
                </>
              )}
            </dl>
          )}
        </div>
      </div>

      <OnChainDetails
        summary="Technical details: how the trace works"
        rows={[
          ['Your edits', 'Made in this browser. Nothing is sent until you press Trace.'],
          ['Tracing', 'POST /demo/:id/trace runs matchLeak (packages/core/detect.ts): it lines your text up with the exam\'s questions, reads question order, option order and wording choices, and compares them with every copy\'s fingerprint. No transaction is sent.'],
          ['Who can trace', "Tracing is a committee job: it needs every copy's fingerprint, which only the sealed committee bundle holds. In this demo the server opens that bundle with the DEMO board key."],
          ['From the blockchain', "The traced centre's copy record (CentreSet) and its current team (EpochChanged: version and members)."],
        ]}
      />
      {st === 'done' && <Note>A leaked copy points to the centre it was sent to, or to the exam board and examiners, who hold every copy. It can't tell those apart.</Note>}
    </Beat>
  );
}

function TraceVerdict({ result }: { result: Result }) {
  if (result.copy)
    return (
      <>
        <Verdict tone="bad" sticker={canary} title={`Traced to ${result.copy}`} big>
          <p>
            {result.matchedBits === result.observedBits ? `All ${result.observedBits}` : `${result.matchedBits} of ${result.observedBits}`} hidden differences in this text match this copy
          </p>
        </Verdict>
        {result.confidence < WEAK_CONFIDENCE && <Note>Weak evidence: only a few hidden differences are left in this text, so treat this as a lead, not proof.</Note>}
      </>
    );
  if (result.observedBits === 0)
    return (
      <Verdict tone="neutral" title="Not enough of the paper left to trace" big>
        <p>None of this text lines up with a question from this exam closely enough to compare it with the copies. That's an honest "can't tell", not an error.</p>
      </Verdict>
    );
  return (
    <Verdict tone="neutral" title="No clear match" big>
      <p>This text is as close to one copy as to another, so we can't say which one leaked. We won't guess.</p>
    </Verdict>
  );
}
