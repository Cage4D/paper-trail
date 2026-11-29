// Per-demo cache of the action responses that GET /demo/:id doesn't return again (the canary
// variants, the decrypted paper, leak excerpts, role addresses). sessionStorage only: it holds
// demo data, never keys or tokens. A reload in the same tab restores everything; in a fresh tab
// the page falls back to what `steps` says (see demoState.ts).
import type { JurorReleaseOutcome } from './jurorFlow';
import type { DemoStart, LeakResult, OpenResult, ReleaseResult, RemoveResult, ScriptsResult, TraceResult } from './types';

export interface DemoCache {
  start?: DemoStart;
  early?: ReleaseResult[]; // beat 2 refusals
  releases?: Partial<Record<'examiner1' | 'examiner2' | 'examiner3', ReleaseResult>>;
  openA1?: OpenResult;
  remove?: RemoveResult;
  scripts?: ScriptsResult;
  openA2?: OpenResult;
  leaks?: LeakResult[];
  /** Beat 6: the juror's excerpt as they're editing it, and which centre's copy it started from. */
  leakDraft?: { text: string; from: 'A' | 'B' };
  /** Beat 6: the last trace and the exact text it traced (to tell when the text was edited since). */
  trace?: { text: string; result: TraceResult };
  /** Juror key mode: what the juror's browser checked and signed for its release (public facts only). */
  jurorRelease?: JurorReleaseOutcome;
}

const key = (id: string) => `pt-demo:${id}`;

export function readDemoCache(id: string): DemoCache {
  try {
    return (JSON.parse(sessionStorage.getItem(key(id)) ?? '{}') as DemoCache) ?? {};
  } catch {
    return {};
  }
}

export function writeDemoCache(id: string, patch: Partial<DemoCache>): DemoCache {
  const next = { ...readDemoCache(id), ...patch };
  try {
    sessionStorage.setItem(key(id), JSON.stringify(next));
  } catch {
    /* quota or private mode: the page still works from `steps` */
  }
  return next;
}
