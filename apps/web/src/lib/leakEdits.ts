// One-click edits the juror can make to a leaked excerpt in beat 6, all in the browser: the kind of
// changes someone hiding a leak might try. Plain text manipulation only (no crypto, no network);
// the API's matchLeak then decides whether the edited text still names a copy.
//
// Question blocks are found with the same "start of a question" rule as the detector
// (packages/core/src/detect.ts, Q_START): "Q3:", "3.", "Question 3)", "Q:".

export type Rng = () => number;

const Q_START = /^\s*(?:q(?:uestion)?\s*\d*\s*[:.)\]-]|\d{1,3}\s*[.):])\s*/i;

interface Blocks {
  head: string[]; // lines before the first question (a title, a note), kept in place
  blocks: string[][]; // each starts with its question line
}

function split(text: string): Blocks {
  const out: Blocks = { head: [], blocks: [] };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (Q_START.test(line)) out.blocks.push([line]);
    else if (out.blocks.length) out.blocks[out.blocks.length - 1].push(line);
    else out.head.push(line);
  }
  const trim = (ls: string[]) => {
    while (ls.length && !ls[ls.length - 1].trim()) ls.pop();
    return ls;
  };
  trim(out.head);
  out.blocks.forEach(trim);
  return out;
}

function join({ head, blocks }: Blocks): string {
  const parts = [...(head.length ? [head.join('\n')] : []), ...blocks.map((b) => b.join('\n'))];
  return parts.length ? `${parts.join('\n\n')}\n` : '';
}

/** Renumber a question line, keeping its style: "Q7:" → "Q2:", "7." → "2.", "Question 7)" → "Question 2)". */
function renumber(line: string, n: number): string {
  if (/^\s*q(?:uestion)?\s*\d+/i.test(line)) return line.replace(/^(\s*q(?:uestion)?\s*)\d+/i, `$1${n}`);
  if (/^\s*\d{1,3}\s*[.):]/.test(line)) return line.replace(/^(\s*)\d{1,3}/, `$1${n}`);
  return line; // "Q:" carries no number
}

const renumbered = (b: Blocks): Blocks => ({ head: b.head, blocks: b.blocks.map((q, i) => [renumber(q[0], i + 1), ...q.slice(1)]) });

/** How many question blocks the text has (as the detector would segment it). */
export function questionCount(text: string): number {
  return split(text).blocks.length;
}

/**
 * Swap two neighbouring letters inside `count` random words of five or more letters (never in a
 * question's number). Each click adds more; past a point a question no longer looks like the paper.
 */
export function addTypos(text: string, rng: Rng = Math.random, count = 4): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const spots: { line: number; at: number; word: string }[] = [];
  lines.forEach((l, li) => {
    const skip = l.match(Q_START)?.[0].length ?? 0;
    for (const m of l.matchAll(/\p{L}{5,}/gu)) {
      if (m.index! < skip) continue;
      // only words where a swap is visible (two neighbouring letters differ)
      if ([...m[0]].some((c, i, a) => i > 0 && i < a.length - 2 && c !== a[i + 1])) spots.push({ line: li, at: m.index!, word: m[0] });
    }
  });
  const chosen = new Set<number>();
  while (chosen.size < Math.min(count, spots.length)) chosen.add(Math.floor(rng() * spots.length));
  // apply right to left within a line so earlier offsets stay valid
  for (const k of [...chosen].sort((a, b) => spots[b].line - spots[a].line || spots[b].at - spots[a].at)) {
    const { line, at, word } = spots[k];
    const letters = [...word];
    const candidates = letters.map((c, i) => (i > 0 && i < letters.length - 2 && c !== letters[i + 1] ? i : -1)).filter((i) => i >= 0);
    const i = candidates[Math.floor(rng() * candidates.length)];
    [letters[i], letters[i + 1]] = [letters[i + 1], letters[i]];
    lines[line] = lines[line].slice(0, at) + letters.join('') + lines[line].slice(at + word.length);
  }
  return lines.join('\n');
}

/** Put the questions in a new random order (always a different one when there are two or more) and renumber them. */
export function shuffleQuestions(text: string, rng: Rng = Math.random): string {
  const b = split(text);
  if (b.blocks.length < 2) return text;
  const order = b.blocks.map((_, i) => i);
  do {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } while (order.every((v, i) => v === i));
  return join(renumbered({ head: b.head, blocks: order.map((i) => b.blocks[i]) }));
}

/** Delete one random question and renumber the rest. */
export function dropQuestion(text: string, rng: Rng = Math.random): string {
  const b = split(text);
  if (!b.blocks.length) return text;
  b.blocks.splice(Math.floor(rng() * b.blocks.length), 1);
  return join(renumbered(b));
}

/** Retype everything in lower case. */
export function lowercase(text: string): string {
  return text.toLowerCase();
}

export const LEAK_EDITS = [
  { id: 'typos', label: 'Add typos', apply: (t: string) => addTypos(t) },
  { id: 'shuffle', label: 'Shuffle the questions', apply: (t: string) => shuffleQuestions(t) },
  { id: 'drop', label: 'Drop a question', apply: (t: string) => dropQuestion(t) },
  { id: 'lower', label: 'Retype it in lowercase', apply: lowercase },
] as const;
