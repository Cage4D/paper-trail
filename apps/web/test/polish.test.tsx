import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useState } from 'react';
import { Segmented } from '../src/components/Segmented';
import { Verify } from '../src/pages/Verify';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Segmented', () => {
  function Pick({ busy }: { busy?: 'A' | 'B' }) {
    const [v, setV] = useState<'A' | 'B'>('B');
    return <Segmented label="Start from" options={[{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }]} value={v} onChange={setV} busy={busy} />;
  }
  it('every option is a button; exactly one is pressed', () => {
    render(<Pick />);
    expect(screen.getByRole('group', { name: 'Start from' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'B' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(screen.getByRole('button', { name: 'A' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'B' }).getAttribute('aria-pressed')).toBe('false');
  });
  it('ignores clicks while an option is busy', () => {
    render(<Pick busy="B" />);
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(screen.getByRole('button', { name: 'B' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'B' }).getAttribute('aria-busy')).toBe('true');
  });
});

describe('Verify: the centre dropdown says what it is waiting for', () => {
  const ID = '0x' + 'ab'.repeat(32);
  it('shows "Loading centres…" with a busy state, then the centres', async () => {
    let answer!: (r: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
      String(input).endsWith('/health') ? new Promise(() => {}) : new Promise<Response>((r) => (answer = r)),
    );
    render(<MemoryRouter><Verify /></MemoryRouter>);
    const select = screen.getByLabelText(/Centre/) as HTMLSelectElement;
    expect(select.textContent).toBe('Enter an exam id first');
    fireEvent.change(screen.getByLabelText('Exam id'), { target: { value: ID } });
    expect(select.textContent).toBe('Loading centres…');
    expect(select.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText("Loading the exam's centres from the API…")).toBeTruthy();
    answer(new Response(JSON.stringify({ examId: ID, centres: [{ centreId: '0x' + '1'.repeat(64), name: 'Centre A' }, { centreId: '0x' + '2'.repeat(64), name: 'Centre B' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    expect(await screen.findByText('2 centres in this exam')).toBeTruthy();
    expect(select.disabled).toBe(false);
    expect(select.getAttribute('aria-busy')).toBeNull();
    expect([...select.options].map((o) => o.text)).toEqual(['Centre A', 'Centre B']);
  });
  it('says so when the exam could not be loaded', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).endsWith('/health') ? new Promise(() => {}) : new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: "That doesn't exist." } }), { status: 404, headers: { 'Content-Type': 'application/json' } }),
    );
    render(<MemoryRouter><Verify /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Exam id'), { target: { value: ID } });
    expect(await screen.findByText("That doesn't exist.")).toBeTruthy();
    expect((screen.getByLabelText(/Centre/) as HTMLSelectElement).textContent).toBe('No centres to show');
  });
});
