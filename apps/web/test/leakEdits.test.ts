import { describe, expect, it } from 'vitest';
import { SAMPLE_PAPER, generateCopies, leakRng, matchLeak, parsePaper, simulateLeak } from '@paper-trail/core';
import { addTypos, dropQuestion, lowercase, questionCount, shuffleQuestions } from '../src/lib/leakEdits';

const paper = parsePaper(SAMPLE_PAPER);
const copies = generateCopies(paper, new Uint8Array(32).fill(5), ['A', 'B']);
const trace = (t: string) => matchLeak(t, paper, copies.tables);
const rng = (seed: number) => leakRng(seed).next;
const stems = (t: string) =>
  t
    .split('\n')
    .filter((l) => /^\s*(q(uestion)?\s*\d*\s*[:.)\]-]|\d{1,3}\s*[.):])/i.test(l))
    .map((l) => l.replace(/^\s*(q(uestion)?\s*\d*\s*[:.)\]-]|\d{1,3}\s*[.):])\s*/i, ''));

describe('beat 6 leak edits (in the browser)', () => {
  const leak = simulateLeak(copies.centres.B.text, 4, 21);

  it('the starting excerpt is traced to Centre B', () => {
    expect(questionCount(leak)).toBe(4);
    expect(trace(leak).copy).toBe('B');
  });

  it('lowercase changes nothing the detector reads', () => {
    const t = lowercase(leak);
    expect(t).toBe(leak.toLowerCase());
    expect(trace(t)).toMatchObject({ copy: 'B', matchedBits: trace(leak).matchedBits, observedBits: trace(leak).observedBits });
  });

  it('shuffle keeps every question, in a new order, renumbered in the same style', () => {
    const t = shuffleQuestions('Q1: alpha one\n- [ ] a\n\nQ2: beta two\n- [ ] b\n\nQ3: gamma three\n- [ ] c\n', rng(3));
    expect(stems(t).sort()).toEqual(['alpha one', 'beta two', 'gamma three']);
    expect(stems(t)).not.toEqual(['alpha one', 'beta two', 'gamma three']);
    expect(t.match(/^Q\d+:/gm)).toEqual(['Q1:', 'Q2:', 'Q3:']);
    for (let s = 1; s <= 20; s++) {
      const u = shuffleQuestions(leak, rng(s));
      expect(questionCount(u)).toBe(4);
      expect(stems(u).sort()).toEqual(stems(leak).sort());
    }
  });

  it('shuffling the questions does not hide the source: option order and phrasing still give it away', () => {
    for (let s = 1; s <= 20; s++) expect(trace(shuffleQuestions(leak, rng(s))).copy).toBe('B');
  });

  it('dropping questions leaves fewer fingerprint bits; dropping them all leaves nothing to trace', () => {
    let t = leak;
    const bits: number[] = [trace(t).observedBits];
    for (let n = 3; n >= 0; n--) {
      t = dropQuestion(t, rng(n + 1));
      expect(questionCount(t)).toBe(n);
      bits.push(trace(t).observedBits);
    }
    expect(bits).toEqual([...bits].sort((a, b) => b - a));
    expect(trace(t)).toMatchObject({ copy: null, observedBits: 0 });
    expect(t).toBe('');
  });

  it('typos swap neighbouring letters only, never touch question numbers, and a few still trace', () => {
    const t = addTypos(leak, rng(9));
    expect(t).not.toBe(leak);
    expect(t.length).toBe(leak.length);
    expect(t.split('\n').map((l) => l.match(/^\s*(q(uestion)?\s*\d*\s*[:.)\]-]|\d{1,3}\s*[.):])/i)?.[0])).toEqual(leak.split('\n').map((l) => l.match(/^\s*(q(uestion)?\s*\d*\s*[:.)\]-]|\d{1,3}\s*[.):])/i)?.[0]));
    expect([...t].sort().join('')).toBe([...leak].sort().join('')); // same letters, rearranged
    expect(trace(t).copy).toBe('B');
  });

  it('many typos wear the evidence down (fewer questions recognised, fewer bits), but what is left still points at B', () => {
    let t = leak;
    for (let i = 0; i < 20; i++) t = addTypos(t, rng(100 + i));
    const before = trace(leak);
    const after = trace(t);
    expect(after.alignedQuestions.length).toBeLessThan(before.alignedQuestions.length);
    expect(after.observedBits).toBeLessThan(before.observedBits);
    expect(after.copy).toBe('B');
  });

  it('renumbering keeps each style ("3.", "Question 3)", "Q:")', () => {
    const t = dropQuestion('Intro line\n\n1. first stem here\na) x\n\nQuestion 2) second stem here\n* y\n\nQ: third stem here\n- [ ] z\n', () => 0);
    expect(t).toBe('Intro line\n\nQuestion 1) second stem here\n* y\n\nQ: third stem here\n- [ ] z\n');
  });
});
