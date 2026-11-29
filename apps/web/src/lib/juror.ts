// Juror key mode, page side: the juror's role key lives in the crypto worker; this page only ever
// holds its encrypted blob (localStorage, Argon2id + AES-256-GCM, like /try) and public facts.
import { useEffect, useState } from 'react';
import { api } from './api';
import { ask } from './cryptoWorker';
import { JUROR_KEY_MODE } from './config';
import type { EncryptedRoleKey } from '@paper-trail/core';
import type { JurorReleaseOutcome } from './jurorFlow';

export const JUROR_KEY_STORE = 'pt-juror-key:v1';
/** Registering sends two native txs at 0.1 QOR each. */
export const REGISTER_MIN_QOR = 0.2;

export type JurorStatus = { address: string; pqc: string; kem: string; balance: string };

export function readJurorBlob(): EncryptedRoleKey | null {
  try {
    const v = JSON.parse(localStorage.getItem(JUROR_KEY_STORE) ?? 'null') as EncryptedRoleKey | null;
    return v && v.v === 1 && typeof v.address === 'string' ? v : null;
  } catch {
    return null;
  }
}
export const writeJurorBlob = (b: EncryptedRoleKey) => localStorage.setItem(JUROR_KEY_STORE, JSON.stringify(b));
export const clearJurorBlob = () => localStorage.removeItem(JUROR_KEY_STORE);

export const jurorWorker = {
  /** New key, made and encrypted in the worker; only the blob and public addresses come back. */
  create: (passphrase: string) => ask<{ blob: EncryptedRoleKey; address: string; evm: string }>({ type: 'my-create', passphrase }),
  unlock: (blob: EncryptedRoleKey, passphrase: string) => ask<{ address: string; evm: string }>({ type: 'my-unlock', blob, passphrase }),
  status: () => ask<JurorStatus>({ type: 'my-status' }),
  register: () => ask<{ pqcTx: string | null; kemTx: string | null; status: JurorStatus; balance: string }>({ type: 'my-register' }),
  card: () => ask<{ address: string; recipientCard: Record<string, unknown> }>({ type: 'juror-card' }),
  release: (a: { demoId: string; examId: string; centreId: string }) => ask<JurorReleaseOutcome>({ type: 'juror-release', ...a }),
};

export const isRegistered = (s: JurorStatus | null) => !!s && s.pqc === 'registered' && s.kem === 'registered';

/** Juror key mode is on here (VITE_JUROR_KEY_MODE) and on the API (JUROR_KEY_MODE). */
export function useJurorMode(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!JUROR_KEY_MODE) return;
    let live = true;
    api<{ enabled: boolean }>('/demo/juror/mode', { timeoutMs: 15_000 })
      .then((r) => live && setOn(!!r.enabled))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return on;
}
