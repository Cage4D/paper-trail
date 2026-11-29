// /demo/juror (juror key mode): make a role key in this browser, get a little testnet QOR for it,
// register its ML-DSA-87 and ML-KEM-1024 keys on QoreChain, then start a demo in which that key is
// Examiner 2. The key never leaves the crypto worker; this page holds only its encrypted blob.
// Every step that can fail offers the plain demo (bot Examiner 2) instead.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { IconCheck, IconKey, IconLoader2, IconX } from '@tabler/icons-react';
import key from '../assets/stickers/key.svg';
import { Banner, Note } from '../components/Banner';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { HashLink } from '../components/HashLink';
import { AppPage } from '../components/Shell';
import { StartError } from '../components/StartError';
import { Term } from '../components/Term';
import { ApiError, api } from '../lib/api';
import { WorkerError } from '../lib/cryptoWorker';
import { useElapsed } from '../lib/hooks';
import { REGISTER_MIN_QOR, clearJurorBlob, isRegistered, jurorWorker, readJurorBlob, useJurorMode, writeJurorBlob, type JurorStatus } from '../lib/juror';
import { startStage, useStartDemo } from '../lib/useStartDemo';

type Stage = 'key' | 'fund' | 'register' | 'start';
type StageState = 'todo' | 'doing' | 'done' | 'failed' | 'skipped';
const STAGES: { id: Stage; label: string }[] = [
  { id: 'key', label: 'Make your key in this browser' },
  { id: 'fund', label: 'Get a little testnet QOR for it' },
  { id: 'register', label: 'Register its quantum-safe keys on QoreChain' },
  { id: 'start', label: 'Start the demo with you as Examiner 2' },
];

/** Poll `fn` until `ok` (or the deadline), every `everyMs`. */
export async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, { timeoutMs, everyMs = 2500 }: { timeoutMs: number; everyMs?: number }): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v) || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

const message = (e: unknown) => (e instanceof ApiError || e instanceof WorkerError || e instanceof Error ? e.message : 'Something went wrong.');

export function JurorSetup() {
  const enabled = useJurorMode();
  const { start, startWith, busy: starting, error: startError } = useStartDemo();
  const [blob, setBlob] = useState(() => readJurorBlob());
  const [pass, setPass] = useState('');
  const [address, setAddress] = useState<string | null>(null);
  const [status, setStatus] = useState<JurorStatus | null>(null);
  const [stages, setStages] = useState<Record<Stage, StageState>>({ key: 'todo', fund: 'todo', register: 'todo', start: 'todo' });
  const [note, setNote] = useState<Partial<Record<Stage, string>>>({});
  const [failure, setFailure] = useState<{ stage: Stage; text: string } | null>(null);
  const [fundTx, setFundTx] = useState<string | null>(null);
  const [regTxs, setRegTxs] = useState<string[]>([]);
  const running = useRef(false);
  const active = (Object.keys(stages) as Stage[]).find((s) => stages[s] === 'doing');
  const elapsed = useElapsed(!!active || starting);
  const mark = (s: Stage, v: StageState, n?: string) => {
    setStages((x) => ({ ...x, [s]: v }));
    if (n !== undefined) setNote((x) => ({ ...x, [s]: n }));
  };

  useEffect(() => {
    if (startError) {
      mark('start', 'failed');
      setFailure({ stage: 'start', text: startError.message });
    }
  }, [startError]);

  /** fund (if needed) → register (if needed) → start, from an unlocked key */
  const carryOn = async () => {
    let s = await jurorWorker.status();
    setStatus(s);
    if (!isRegistered(s)) {
      if (Number(s.balance) < REGISTER_MIN_QOR) {
        mark('fund', 'doing', 'Asking the relayer for 0.3 testnet QOR…');
        try {
          const r = await api<{ txHash: string }>('/demo/juror/fund', { method: 'POST', body: { address: s.address }, timeoutMs: 90_000 });
          setFundTx(r.txHash);
        } catch (e) {
          mark('fund', 'failed');
          setFailure({ stage: 'fund', text: message(e) });
          return;
        }
        mark('fund', 'doing', 'Waiting for the QOR to arrive…');
        s = await waitFor(() => jurorWorker.status(), (x) => Number(x.balance) >= REGISTER_MIN_QOR, { timeoutMs: 60_000 });
        setStatus(s);
        if (Number(s.balance) < REGISTER_MIN_QOR) {
          mark('fund', 'failed');
          setFailure({ stage: 'fund', text: 'The testnet QOR hasn’t arrived after a minute. QoreChain may be slow right now.' });
          return;
        }
        mark('fund', 'done', `${s.balance} testnet QOR`);
      } else mark('fund', 'skipped', `Already holds ${s.balance} testnet QOR`);

      mark('register', 'doing', 'Signing two registrations in this browser and sending them to QoreChain…');
      try {
        const r = await jurorWorker.register();
        setRegTxs([r.pqcTx, r.kemTx].filter((x): x is string => !!x));
        mark('register', 'doing', 'Waiting until QoreChain shows both keys as registered…');
        s = isRegistered(r.status) ? r.status : await waitFor(() => jurorWorker.status(), isRegistered, { timeoutMs: 90_000 });
        setStatus(s);
      } catch (e) {
        mark('register', 'failed');
        setFailure({ stage: 'register', text: message(e) });
        return;
      }
      if (!isRegistered(s)) {
        mark('register', 'failed');
        setFailure({ stage: 'register', text: 'QoreChain doesn’t show both keys as registered yet. Try again in a minute.' });
        return;
      }
      mark('register', 'done', 'ML-DSA-87 and ML-KEM-1024 keys registered');
    } else {
      mark('fund', 'skipped', 'Not needed: the keys are already registered');
      mark('register', 'skipped', 'Already registered on QoreChain');
    }

    mark('start', 'doing', 'Checking your key on QoreChain and setting up the exam…');
    const card = await jurorWorker.card();
    await startWith({ examiner2: card });
  };

  const go = async (e?: FormEvent) => {
    e?.preventDefault();
    if (running.current) return;
    running.current = true;
    setFailure(null);
    try {
      mark('key', 'doing', blob ? 'Unlocking your key…' : 'Making your key (a few seconds)…');
      try {
        if (blob) {
          const r = await jurorWorker.unlock(blob, pass);
          setAddress(r.address);
        } else {
          const r = await jurorWorker.create(pass);
          writeJurorBlob(r.blob);
          setBlob(r.blob);
          setAddress(r.address);
        }
        setPass('');
        mark('key', 'done');
      } catch (err) {
        mark('key', 'failed');
        setFailure({ stage: 'key', text: message(err) });
        return;
      }
      await carryOn();
    } catch (err) {
      setFailure({ stage: active ?? 'start', text: message(err) });
    } finally {
      running.current = false;
    }
  };

  const forget = () => {
    clearJurorBlob();
    setBlob(null);
    setAddress(null);
    setStatus(null);
    setFailure(null);
    setStages({ key: 'todo', fund: 'todo', register: 'todo', start: 'todo' });
  };

  const unlocked = stages.key === 'done';
  const busyLabel = starting ? `${startStage(elapsed).label} ${elapsed} s` : `${note[active ?? 'key'] ?? 'Working…'} ${elapsed} s`;

  return (
    <AppPage>
      <section className="pt-wrap pt-section pt-col" style={{ gap: 24, maxWidth: 820, marginLeft: 'auto', marginRight: 'auto' }}>
        <img src={key} alt="" aria-hidden="true" className="pt-empty__art" />
        <h1 className="pt-h1 pt-h1--xl">Play Examiner 2 with your own key</h1>
        <p className="pt-lead">
          In the plain demo, our server holds every key, including Examiner 2's. Here you make Examiner 2's key yourself, in this browser. It's registered on QoreChain, your share of the paper's key is locked to it, and when you release the paper your browser signs it with your <Term k="signature">quantum-safe signature</Term> key (ML-DSA-87). The server never sees your key: it only passes your signed release on to the blockchain.
        </p>
        <p className="pt-muted">
          Takes about a minute longer than the plain demo. Practice blockchain (testnet) only. Or{' '}
          <button type="button" className="pt-linkbtn" onClick={start}>
            play the plain demo
          </button>{' '}
          instead.
        </p>

        {!enabled && <Banner tone="info">Playing with your own key isn't switched on for this server right now. The plain demo works the same way, with a demo Examiner 2.</Banner>}

        <ol className="pt-jsteps" aria-label="Setting up your key">
          {STAGES.map((s) => (
            <li key={s.id} className={`pt-jstep pt-jstep--${stages[s.id]}`}>
              <span className="pt-jstep__mark" aria-hidden>
                {stages[s.id] === 'done' || stages[s.id] === 'skipped' ? <IconCheck size={16} stroke={2.5} /> : stages[s.id] === 'failed' ? <IconX size={16} stroke={2.5} /> : stages[s.id] === 'doing' ? <IconLoader2 size={16} stroke={2} className="pt-spin" /> : null}
              </span>
              <span className="pt-col" style={{ gap: 2 }}>
                <strong>{s.label}</strong>
                {note[s.id] && <span className="pt-small pt-muted">{note[s.id]}</span>}
              </span>
              <span className="sr-only"> ({stages[s.id]})</span>
            </li>
          ))}
        </ol>

        {address && (
          <dl className="pt-kv">
            <dt>Your Examiner 2 address</dt>
            <dd>
              <HashLink value={address} kind="address" small />
            </dd>
            {status && (
              <>
                <dt>Balance</dt>
                <dd className="pt-mono">{status.balance} testnet QOR</dd>
              </>
            )}
            {fundTx && (
              <>
                <dt>QOR sent by the relayer</dt>
                <dd>
                  <HashLink value={fundTx} small copy={false} />
                </dd>
              </>
            )}
            {regTxs.length > 0 && (
              <>
                <dt>Registrations you signed</dt>
                <dd className="pt-row" style={{ gap: 8 }}>
                  {regTxs.map((t) => (
                    <HashLink key={t} value={t} small copy={false} />
                  ))}
                </dd>
              </>
            )}
          </dl>
        )}

        {!unlocked && (
          <form className="pt-col" style={{ gap: 12 }} onSubmit={go}>
            <Field
              label={blob ? 'Passphrase for your saved key' : 'Choose a passphrase (at least 8 characters)'}
              help={blob ? `Your key ${blob.address.slice(0, 10)}… is saved in this browser, locked with your passphrase.` : 'It locks your key in this browser (Argon2id + AES-256-GCM). We never see it, and it can’t be recovered.'}
            >
              <input className="pt-input" type="password" autoComplete={blob ? 'current-password' : 'new-password'} minLength={8} value={pass} onChange={(e) => setPass(e.target.value)} />
            </Field>
            <div className="pt-row" style={{ gap: 12 }}>
              <Button type="submit" variant="primary" size="lg" icon={<IconKey size={20} stroke={2} aria-hidden />} disabled={!enabled || pass.length < 8} busy={!!active || starting} busyLabel={busyLabel}>
                {blob ? 'Unlock my key and continue' : 'Make my key and continue'}
              </Button>
              {blob && (
                <Button variant="ghost" onClick={forget}>
                  Make a new key instead
                </Button>
              )}
            </div>
          </form>
        )}
        {unlocked && (active || starting) && <Banner tone="wait">{busyLabel}</Banner>}

        {failure && failure.stage !== 'start' && (
          <Banner
            tone="error"
            action={
              <span className="pt-row" style={{ gap: 8 }}>
                {unlocked && (
                  <Button size="sm" onClick={() => void (async () => { if (running.current) return; running.current = true; setFailure(null); try { await carryOn(); } catch (e) { setFailure({ stage: 'start', text: message(e) }); } finally { running.current = false; } })()}>
                    Try again
                  </Button>
                )}
                <Button size="sm" variant="primary" onClick={start} busy={starting}>
                  Play with the demo Examiner 2
                </Button>
              </span>
            }
          >
            {failure.text}
          </Banner>
        )}
        {failure?.stage === 'start' && startError && <StartError code={startError.code} message={startError.message} onRetry={() => void carryOn()} />}
        {failure?.stage === 'start' && !startError && <Banner tone="error" action={<Button size="sm" variant="primary" onClick={start}>Play with the demo Examiner 2</Button>}>{failure.text}</Banner>}

        <Note>
          The relayer gives each new key 0.3 testnet QOR, enough for its two registrations (0.1 QOR each), with a daily limit. If that's used up or the relayer is low, play the plain demo: it shows the same steps with a demo Examiner 2. <Link to="/try">Try the encryption</Link> uses the same kind of key.
        </Note>
      </section>
    </AppPage>
  );
}
