import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { SAMPLE_PAPER, generateCopies, matchLeak, parsePaper, simulateLeak } from '@paper-trail/core';
import { BeatLeak } from '../src/components/BeatLeak';
import type { DemoCache } from '../src/lib/demoCache';
import type { BeatState } from '../src/lib/demoState';
import { questionCount } from '../src/lib/leakEdits';

const paper = parsePaper(SAMPLE_PAPER);
const copies = generateCopies(paper, new Uint8Array(32).fill(8), ['A', 'B']);
const NAME: Record<string, string> = { A: 'Centre A', B: 'Centre B', master: 'the master copy (committee)' };
const variants = { master: copies.master.text, A: copies.centres.A.text, B: copies.centres.B.text };

/** Stand-in for the API: /trace runs the real matchLeak; /leak simulates one as the server does. */
function mockApi(opts: { traceStatus?: number } = {}) {
  const calls: { path: string; body: { text?: string; centre?: string } }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ path, body });
    const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    const traced = (text: string) => {
      const m = matchLeak(text, paper, copies.tables);
      const copy = m.copy ? NAME[m.copy] : null;
      return {
        beat: 6,
        result: { copy, confidence: m.confidence, matchedBits: m.matchedBits, observedBits: m.observedBits, distanceToRunnerUp: m.distanceToRunnerUp, alignedQuestions: m.alignedQuestions.length },
        centre: m.copy && m.copy !== 'master' ? { centreId: '0x' + '1'.repeat(64), name: copy, commitment: '0x' + '2'.repeat(64), setTx: '0x' + '3'.repeat(64), setExplorer: 'x', epoch: 1, recipients: [{ address: '0xabc', roleAddress: 'qor1abc' }], epochTx: '0x' + '4'.repeat(64), epochExplorer: 'x' } : null,
        note: 'Canary attribution …',
      };
    };
    if (path.endsWith('/trace')) {
      if (opts.traceStatus) return json(opts.traceStatus, { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in a few minutes.' } });
      return json(200, traced(body.text));
    }
    if (path.endsWith('/leak')) {
      const text = simulateLeak(variants[body.centre as 'A' | 'B'], 3, 5);
      return json(200, { ...traced(text), leakedExcerpt: text });
    }
    return json(404, { error: { code: 'NOT_FOUND', message: "That doesn't exist." } });
  });
  return calls;
}

function Harness({ initial, st = 'running' }: { initial: DemoCache; st?: BeatState }) {
  const [cache, setCache] = useState<DemoCache>(initial);
  return <BeatLeak demoId="d1" st={st} cache={cache} fallback={null} onCache={(p) => setCache((c) => ({ ...c, ...p }))} onTraced={() => undefined} />;
}

const box = () => screen.getByLabelText('The leaked text') as HTMLTextAreaElement;
const click = async (name: RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const withStart = { start: { variants, roles: {} } as unknown as DemoCache['start'] };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('beat 6: the juror leaks and traces the paper', () => {
  it('pre-fills a leak of Centre B in the browser (no API call), traces it, and shows the centre on chain', async () => {
    const calls = mockApi();
    render(<Harness initial={withStart} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    expect(questionCount(box().value)).toBe(3);
    expect(screen.getByRole('button', { name: "Centre B's copy" }).getAttribute('aria-pressed')).toBe('true');
    expect(calls).toHaveLength(0);
    await click(/^Trace$/);
    await screen.findByText('Traced to Centre B');
    expect(calls).toEqual([{ path: '/demo/d1/trace', body: { text: box().value } }]);
    expect(screen.getByText(/hidden differences in this text match this copy/)).toBeTruthy();
    expect(screen.getByText('Team version')).toBeTruthy();
    expect(screen.getByText(/opens that bundle with the DEMO board key/)).toBeTruthy();
  });

  it('the one-click edits change the text in the browser; a shuffled copy is still traced; the result says when it is out of date', async () => {
    mockApi();
    render(<Harness initial={withStart} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    await click(/^Trace$/);
    await screen.findByText('Traced to Centre B');
    const before = box().value;
    await click(/Shuffle the questions/);
    expect(box().value).not.toBe(before);
    expect(screen.getByText(/changed the text since this trace/)).toBeTruthy();
    await click(/Retype it in lowercase/);
    expect(box().value).toBe(box().value.toLowerCase());
    await click(/Add typos/);
    await click(/^Trace$/);
    await screen.findByText('Traced to Centre B');
    expect(screen.queryByText(/changed the text since this trace/)).toBeNull();
  });

  it('dropping every question disables Trace; text with none of the paper left is "Not enough of the paper left to trace", not an error', async () => {
    mockApi();
    render(<Harness initial={withStart} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    for (let i = 0; i < 3; i++) await click(/Drop a question/);
    expect(box().value).toBe('');
    expect((screen.getByRole('button', { name: /^Trace$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'Totally unrelated words about the weather and lunch.' } });
    await click(/^Trace$/);
    await screen.findByText('Not enough of the paper left to trace');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("starting from Centre A's copy traces to Centre A", async () => {
    mockApi();
    render(<Harness initial={withStart} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    await click(/Centre A's copy/);
    await waitFor(() => expect(screen.getByRole('button', { name: "Centre A's copy" }).getAttribute('aria-pressed')).toBe('true'));
    await click(/^Trace$/);
    await screen.findByText('Traced to Centre A');
  });

  it('with no cached copies (a fresh tab) it asks the API for a simulated leak instead', async () => {
    const calls = mockApi();
    render(<Harness initial={{}} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    expect(calls[0]).toEqual({ path: '/demo/d1/leak', body: { centre: 'B' } });
    expect(await screen.findByText('Traced to Centre B')).toBeTruthy();
  });

  it('refuses text over 20 kB before sending, and shows API errors as given', async () => {
    const calls = mockApi({ traceStatus: 429 });
    render(<Harness initial={withStart} />);
    await waitFor(() => expect(box().value).not.toBe(''));
    fireEvent.change(box(), { target: { value: 'é'.repeat(10 * 1024 + 1) } });
    expect(screen.getByText(/the tracer takes at most 20 kB/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /^Trace$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box(), { target: { value: 'Q1: a short leak' } });
    await click(/^Trace$/);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Too many requests/);
    expect(calls.filter((c) => c.path.endsWith('/trace'))).toHaveLength(1);
  });

  it('shows nothing editable before beat 5 is done', () => {
    mockApi();
    render(<Harness initial={withStart} st="pending" />);
    expect(screen.queryByLabelText('The leaked text')).toBeNull();
  });
});
