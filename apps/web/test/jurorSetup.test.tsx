import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';

// the crypto worker, mocked: it plays a browser key that starts empty and unregistered
const worker = vi.hoisted(() => ({
  state: { balance: '0.0000', pqc: 'not-registered', kem: 'not-registered' },
  calls: [] as string[],
  failRegister: false,
}));
vi.mock('../src/lib/cryptoWorker', () => ({
  WorkerError: class WorkerError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
    }
  },
  stopWorker: () => undefined,
  ask: async (m: { type: string; passphrase?: string }) => {
    worker.calls.push(m.type);
    const address = 'qor1jurorjurorjurorjurorjurorjurorjuror0';
    if (m.type === 'my-create') return { blob: { v: 1, kdf: 'argon2id', params: {}, salt: 's', nonce: 'n', ciphertext: 'c', address }, address, evm: '0xabc' };
    if (m.type === 'my-unlock') {
      if (m.passphrase !== 'correct horse') throw Object.assign(new Error("That passphrase doesn't unlock this key."), { code: 'BAD_PASSPHRASE' });
      return { address, evm: '0xabc' };
    }
    if (m.type === 'my-status') return { address, ...worker.state };
    if (m.type === 'my-register') {
      if (worker.failRegister) throw new Error('KEM registration failed (code 5)');
      worker.state = { ...worker.state, pqc: 'registered', kem: 'registered', balance: '0.1000' };
      return { pqcTx: 'A'.repeat(64), kemTx: 'B'.repeat(64), status: { address, ...worker.state }, balance: worker.state.balance };
    }
    if (m.type === 'juror-card') return { address, recipientCard: { v: 1, address } };
    throw new Error(`unexpected ${m.type}`);
  },
}));
vi.mock('../src/lib/config', async (orig) => ({ ...(await orig<typeof import('../src/lib/config')>()), JUROR_KEY_MODE: true }));

import { JurorSetup } from '../src/pages/JurorSetup';
import { JUROR_KEY_STORE } from '../src/lib/juror';

function mockApi(o: { enabled?: boolean; fund?: [number, unknown] } = {}) {
  const sent: { path: string; body?: Record<string, unknown> }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ path, body });
    const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/health') return new Promise(() => {});
    if (path === '/demo/juror/mode') return json(200, { enabled: o.enabled ?? true });
    if (path === '/demo/juror/fund') {
      if (o.fund) return json(...o.fund);
      worker.state = { ...worker.state, balance: '0.3000' };
      return json(200, { txHash: 'C'.repeat(64), qor: '0.3' });
    }
    if (path === '/demo/start') return json(201, { demoId: 'demo-1', examId: '0x' + 'e'.repeat(64), variants: { master: '', A: '', B: '' }, roles: {}, centres: {} });
    return json(404, { error: { code: 'NOT_FOUND', message: "That doesn't exist." } });
  });
  return sent;
}

function DemoStub() {
  return <p>demo page {useParams().demoId}</p>;
}
const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/demo/juror']}>
      <Routes>
        <Route path="/demo/juror" element={<JurorSetup />} />
        <Route path="/demo/:demoId" element={<DemoStub />} />
      </Routes>
    </MemoryRouter>,
  );
const typePass = (v: string) => fireEvent.change(screen.getByLabelText(/passphrase/i), { target: { value: v } });

beforeEach(() => {
  worker.state = { balance: '0.0000', pqc: 'not-registered', kem: 'not-registered' };
  worker.calls = [];
  worker.failRegister = false;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('/demo/juror: play Examiner 2 with your own key', () => {
  it('makes a key, gets the drip, registers both keys, then starts a demo with the card as Examiner 2', async () => {
    const sent = mockApi();
    renderPage();
    await waitFor(() => expect((screen.getByRole('button', { name: /Make my key and continue/ }) as HTMLButtonElement).disabled).toBe(true)); // no passphrase yet
    typePass('correct horse');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Make my key and continue/ }));
    });
    await screen.findByText('demo page demo-1');
    expect(worker.calls).toEqual(['my-create', 'my-status', 'my-status', 'my-register', 'juror-card']);
    expect(JSON.parse(localStorage.getItem(JUROR_KEY_STORE)!)).toMatchObject({ v: 1, kdf: 'argon2id' }); // only the encrypted blob is stored
    expect(sent.find((x) => x.path === '/demo/juror/fund')!.body).toEqual({ address: 'qor1jurorjurorjurorjurorjurorjurorjuror0' });
    expect(sent.find((x) => x.path === '/demo/start')!.body).toEqual({ examiner2: { address: 'qor1jurorjurorjurorjurorjurorjurorjuror0', recipientCard: { v: 1, address: 'qor1jurorjurorjurorjurorjurorjurorjuror0' } } });
  });

  it('when the drip is refused it says why and offers the demo Examiner 2 instead', async () => {
    const sent = mockApi({ fund: [503, { error: { code: 'JUROR_UNAVAILABLE', message: "Playing Examiner 2 with your own key isn't available right now: the relayer is low on testnet QOR. You can play with the demo Examiner 2 instead." } }] });
    renderPage();
    await waitFor(() => screen.getByRole('button', { name: /Make my key and continue/ }));
    typePass('correct horse');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Make my key and continue/ }));
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/relayer is low on testnet QOR/);
    expect(worker.calls).not.toContain('my-register');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Play with the demo Examiner 2/ }));
    });
    await screen.findByText('demo page demo-1');
    expect(sent.find((x) => x.path === '/demo/start')!.body).toEqual({}); // the plain bot demo
  });

  it('a registration failure offers to try again or play the bot demo', async () => {
    mockApi();
    worker.failRegister = true;
    renderPage();
    await waitFor(() => screen.getByRole('button', { name: /Make my key and continue/ }));
    typePass('correct horse');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Make my key and continue/ }));
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/KEM registration failed/);
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy();
    worker.failRegister = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    });
    await screen.findByText('demo page demo-1');
  });

  it('a key saved in this browser is unlocked with its passphrase; an already registered key skips the drip and registration', async () => {
    const sent = mockApi();
    localStorage.setItem(JUROR_KEY_STORE, JSON.stringify({ v: 1, kdf: 'argon2id', params: {}, salt: 's', nonce: 'n', ciphertext: 'c', address: 'qor1jurorjurorjurorjurorjurorjurorjuror0' }));
    worker.state = { balance: '0.1000', pqc: 'registered', kem: 'registered' };
    renderPage();
    await waitFor(() => screen.getByRole('button', { name: /Unlock my key and continue/ }));
    typePass('wrong passphrase');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Unlock my key and continue/ }));
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/doesn't unlock this key/);
    typePass('correct horse');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Unlock my key and continue/ }));
    });
    await screen.findByText('demo page demo-1');
    expect(sent.some((x) => x.path === '/demo/juror/fund')).toBe(false);
    expect(worker.calls).not.toContain('my-register');
  });

  it("is switched off when the API's juror mode is off", async () => {
    mockApi({ enabled: false });
    renderPage();
    await screen.findByText(/isn't switched on for this server/);
    typePass('correct horse');
    expect((screen.getByRole('button', { name: /Make my key and continue/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
