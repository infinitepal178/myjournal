// Commitments: your focus habits on top, "Review N now" (one per screen), then
// one-time commitments as a dated checklist (unresolved first, then the next
// 15 days) and repeating ones in a 15-day grid: tap a square to mark Full,
// Partial or None for that day. #commitments/review and #commitments/habits
// open the review and the habit board (CommitmentBoard.tsx).

import { useEffect, useMemo, useRef, useState } from 'react';
import { AnswerControls, CalendarLink, type Answer } from '../components/FollowUps';
import type { Tab } from '../App';
import type { ToastState } from '../components/ui';
import { HabitBoard, HabitWidget, ReviewFlow } from './CommitmentBoard';
import { keepNote } from '../lib/habitBoard';
import { addDays, dateKey, formatDay, plural, weekday } from '../lib/dates';
import {
  ADHERENCE_LABEL,
  AGAIN_CHOICES,
  REPEAT_CHOICES,
  STATUS_LABEL,
  WHEN_LABEL,
  applyAnswer,
  describeDue,
  detectPeople,
  dueFollowUps,
  dueDate,
  habitStats,
  isScheduled,
  logDay,
  newFollowUp,
  newHabit,
  repeatLabel,
  type Adherence,
  type FollowUp,
  type FollowUpFile,
  type When,
} from '../lib/followups';
import { explainError } from '../lib/github';
import type { Journal, Overview } from '../lib/journal';
import { knownPeople } from '../lib/journalIndex';

const HORIZON = 15;
const CYCLE: (Adherence | undefined)[] = [undefined, 'full', 'partial', 'none'];

interface Props {
  journal: Journal;
  overview: Overview;
  sub?: string;
  onSaved: (f: FollowUpFile) => void;
  toast: (t: ToastState) => void;
  goTo: (t: Tab, sub?: string) => void;
}

export function Commitments(props: Props) {
  const [mode, ...rest] = (props.sub ?? '').split('/');
  if (mode === 'review') return <ReviewFlow {...props} only={rest.join('/') || undefined} />;
  if (mode === 'habits') return <HabitBoard {...props} />;
  return <CommitmentList {...props} />;
}

function CommitmentList({ journal, overview, onSaved, toast, goTo }: Props) {
  const today = dateKey();
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [edits, setEdits] = useState<Record<string, FollowUp>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const people = useMemo(() => knownPeople(overview.index, overview.config.people), [overview]);

  // The file as it will be after saving: saved items with unsaved edits on top.
  const items = useMemo(() => {
    const map = new Map(overview.followUps.items.map((i) => [i.id, i]));
    for (const e of Object.values(edits)) map.set(e.id, e);
    return [...map.values()];
  }, [overview.followUps, edits]);

  const horizonEnd = addDays(today, HORIZON - 1);
  const oneTime = items.filter((i) => i.status === 'open' && !i.repeat).sort((a, b) => a.due.localeCompare(b.due));
  const unresolved = oneTime.filter((i) => i.due < today);
  const next = oneTime.filter((i) => i.due >= today && i.due <= horizonEnd);
  const later = oneTime.filter((i) => i.due > horizonEnd);
  const board = overview.followUps.habits;
  const waiting = new Set(board?.queue ?? []);
  const repeating = items.filter((i) => i.status === 'open' && i.repeat && !waiting.has(i.id)).sort((a, b) => a.created.localeCompare(b.created));
  const dueNow = dueFollowUps(overview.followUps, today);
  const closed = items.filter((i) => i.status !== 'open').sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''));
  const pending = Object.keys(answers).length + Object.keys(edits).length;
  const gridDays = Array.from({ length: HORIZON }, (_, i) => addDays(today, i - 7));

  const edit = (f: FollowUp) => setEdits((e) => ({ ...e, [f.id]: f }));
  const answer = (id: string, a: Answer | null) =>
    setAnswers((prev) => {
      const nextA = { ...prev };
      if (a) nextA[id] = a;
      else delete nextA[id];
      return nextA;
    });

  function tapCell(f: FollowUp, day: string) {
    const current = f.log?.[day]?.a;
    const nextA = CYCLE[(CYCLE.indexOf(current) + 1) % CYCLE.length];
    edit(logDay(f, day, nextA ? { a: nextA, ...(f.log?.[day]?.note ? { note: f.log[day].note } : {}) } : null, today));
    // Say exactly what the tap did (it's saved with the Save button).
    toast({ text: `${f.text}: ${nextA ? ADHERENCE_LABEL[nextA] : 'cleared'} ${day === today ? 'today' : formatDay(day)}` });
  }

  // The day rows scroll sideways together; they open with today in view.
  const boardRef = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  const onRowScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (syncing.current) return;
    syncing.current = true;
    const x = e.currentTarget.scrollLeft;
    boardRef.current?.querySelectorAll<HTMLDivElement>('.hg-row').forEach((r) => {
      if (r !== e.currentTarget) r.scrollLeft = x;
    });
    requestAnimationFrame(() => (syncing.current = false));
  };
  useEffect(() => {
    const rows = boardRef.current?.querySelectorAll<HTMLDivElement>('.hg-row');
    if (!rows?.length) return;
    const head = rows[0];
    const todayEl = head.querySelector<HTMLElement>('.is-today');
    if (!todayEl) return;
    // Today plus two days ahead at the right edge.
    const x = Math.max(0, todayEl.offsetLeft - head.offsetLeft + todayEl.offsetWidth + 2 * 36 - head.clientWidth + 4);
    rows.forEach((r) => (r.scrollLeft = x));
  }, [repeating.length]);

  async function save() {
    setSaving(true);
    try {
      const changes = new Map(Object.values(edits).map((e) => [e.id, e]));
      for (const [id, a] of Object.entries(answers)) {
        const item = items.find((i) => i.id === id);
        if (item) changes.set(id, applyAnswer(item, a, today));
      }
      const file = await journal.saveFollowUps([...changes.values()], 'commitments');
      onSaved(file);
      setAnswers({});
      setEdits({});
      setOpenId(null);
      toast({ text: `Saved ${plural(changes.size, 'change')}` });
    } catch (e) {
      toast({ text: explainError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  const row = (f: FollowUp) => {
    const open = openId === f.id;
    const a = answers[f.id];
    const overdue = f.due < today;
    return (
      <div key={f.id} className={`card commit${overdue ? ' overdue' : ''}`}>
        <button type="button" className="commit-head" aria-expanded={open} onClick={() => setOpenId(open ? null : f.id)}>
          <span className={`tick${a ? ` tick-${a.choice}` : ''}`} aria-hidden="true" />
          <span className="commit-text">{f.text}</span>
          <span className={`due${overdue ? ' late' : ''}`}>
            {overdue ? '⚠ ' : ''}
            {describeDue(f.due, today)}
          </span>
        </button>
        {a && !open && (
          <div className="tiny muted pending-note">
            Unsaved:{' '}
            {a.choice === 'later'
              ? `ask ${WHEN_LABEL[a.later ?? 'in-a-week'].toLowerCase()}`
              : a.choice === 'dropped'
                ? 'drop it'
                : `${ADHERENCE_LABEL[a.choice as Adherence] ?? ''}${a.keep ? `, then ${repeatLabel(a.keep).toLowerCase()}` : a.again ? `, check again ${WHEN_LABEL[a.again].toLowerCase()}` : ', close it'}`}
          </div>
        )}
        {open && (
          <div className="stack commit-body">
            <div className="tiny muted">
              Said on {formatDay(f.created)}
              {f.people.length ? ` · ${f.people.join(', ')}` : ''}
            </div>
            <AnswerControls item={f} answer={a} keepNote={keepNote({ ...overview.followUps, items }, f.id)} onChange={(x) => answer(f.id, x)} />
            <CalendarLink f={f} today={today} />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="narrow stack" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <span className="kicker">Commitments</span>
        <h1 className="title">What I said I'd do</h1>
        <p className="small muted" style={{ margin: 0 }}>
          The next {HORIZON} days. Tap a commitment to answer it, or a square to mark a habit day.
        </p>
      </div>

      <HabitWidget file={overview.followUps} goTo={goTo} />

      {dueNow.length > 0 && (
        <div className="card strong stack">
          <div>
            <h2>{plural(dueNow.length, 'commitment')} to review now</h2>
            <span className="small muted">One at a time: how much you stuck to it, then what's next.</span>
          </div>
          <button className="btn primary" onClick={() => goTo('commitments', 'review')}>
            Review {dueNow.length} now
          </button>
        </div>
      )}

      <div className="stats">
        <div className={`stat${unresolved.length ? ' stat-late' : ''}`}>
          <strong>{unresolved.length}</strong>
          <span>unresolved</span>
        </div>
        <div className="stat">
          <strong>{next.length}</strong>
          <span>next {HORIZON} days</span>
        </div>
        <div className="stat">
          <strong>{repeating.length}</strong>
          <span>repeating</span>
        </div>
      </div>

      <section className="stack" aria-labelledby="one-time-h">
        <h2 className="label" id="one-time-h">
          One-time
        </h2>
        {unresolved.length === 0 && next.length === 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Nothing due in the next {HORIZON} days.
          </p>
        )}
        {unresolved.map(row)}
        {next.map(row)}
        {later.length > 0 && (
          <details>
            <summary className="small muted">Later ({later.length})</summary>
            <div className="stack" style={{ marginTop: 10 }}>
              {later.map(row)}
            </div>
          </details>
        )}
      </section>

      <section className="stack" aria-labelledby="habits-h">
        <h2 className="label" id="habits-h">
          {board ? 'Focus habits' : 'Repeating'} · last 7 days and next 7
        </h2>
        {repeating.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            Nothing repeating yet. Answer a commitment with "Keep reminding me", or add one below.
          </p>
        ) : (
          <div className="card habit-board" ref={boardRef}>
            <div className="hg-row hg-head" aria-hidden="true" onScroll={onRowScroll}>
              {gridDays.map((d) => (
                <span key={d} className={d === today ? 'is-today' : undefined}>
                  {'MTWTFSS'[weekday(d)]}
                  <br />
                  {Number(d.slice(8))}
                </span>
              ))}
            </div>
            {repeating.map((f) => {
              const open = openId === f.id;
              const s = habitStats(f, today);
              return (
                <div key={f.id} className="habit">
                  <button type="button" className="habit-name" aria-expanded={open} onClick={() => setOpenId(open ? null : f.id)}>
                    <span className="fu-text">{f.text}</span>
                    <span className="tiny muted">
                      {repeatLabel(f.repeat!.every)} · {s.full}/{s.scheduled} full
                    </span>
                  </button>
                  <div className="hg-row" role="group" aria-label={`${f.text}, last 7 days and next 7`} onScroll={onRowScroll}>
                    {gridDays.map((d) => {
                      if (!isScheduled(f, d)) return <span key={d} className="cell off" aria-hidden="true" />;
                      const a = f.log?.[d]?.a;
                      const future = d > today;
                      return (
                        <button
                          key={d}
                          type="button"
                          className={`cell ${a ? `c-${a}` : future ? 'c-future' : 'c-empty'}${d === today ? ' is-today' : ''}`}
                          disabled={future}
                          aria-label={`${formatDay(d)}: ${a ? ADHERENCE_LABEL[a] : future ? 'coming up' : 'not answered'}`}
                          onClick={() => tapCell(f, d)}
                        />
                      );
                    })}
                  </div>
                  {open && (
                    <div className="stack habit-body">
                      <div className="tiny muted">
                        Last 15 days: {s.full} full · {s.partial} partial · {s.none} none{s.missed ? ` · ${s.missed} not answered` : ''}
                      </div>
                      <div className="chips" role="group" aria-label="How often?">
                        {REPEAT_CHOICES.map((n) => (
                          <button
                            key={n}
                            type="button"
                            className="chip"
                            aria-pressed={f.repeat!.every === n}
                            onClick={() => edit(logDay({ ...f, repeat: { every: n, start: today } }, today, f.log?.[today] ?? null, today))}
                          >
                            {repeatLabel(n)}
                          </button>
                        ))}
                      </div>
                      <div className="row">
                        <button type="button" className="btn sm" onClick={() => edit({ ...f, status: 'habit', closed: today })}>
                          It's a habit now ✓
                        </button>
                        <button type="button" className="btn sm ghost" onClick={() => edit({ ...f, status: 'dropped', closed: today })}>
                          Stop reminding me
                        </button>
                      </div>
                      <CalendarLink f={f} today={today} />
                    </div>
                  )}
                </div>
              );
            })}
            <div className="legend">
              <span>
                <i className="cell c-full" /> full
              </span>
              <span>
                <i className="cell c-partial" /> partial
              </span>
              <span>
                <i className="cell c-none" /> none
              </span>
              <span>
                <i className="cell c-empty" /> not answered
              </span>
            </div>
          </div>
        )}
      </section>

      {board && board.queue.length > 0 && (
        <p className="small muted" style={{ margin: 0 }}>
          Up next: {board.queue.map((id) => items.find((i) => i.id === id)?.text).filter(Boolean).join(' · ')}.{' '}
          <a href="#commitments/habits">Manage</a>
        </p>
      )}

      <NewCommitment from={today} known={people} onAdd={edit} />

      {pending > 0 && (
        <div className="flow-foot save-bar">
          <button className="btn ghost" onClick={() => (setAnswers({}), setEdits({}))} disabled={saving}>
            Undo
          </button>
          <button className="btn primary" disabled={saving} onClick={save}>
            {saving ? 'Saving…' : `Save ${plural(pending, 'change')}`}
          </button>
        </div>
      )}

      <details className="card">
        <summary>Closed ({closed.length})</summary>
        <div className="stack" style={{ marginTop: 12 }}>
          {closed.length === 0 && <p className="small muted" style={{ margin: 0 }}>Answered commitments show here with what you wrote.</p>}
          {closed.map((f) => {
            const s = f.repeat ? habitStats(f, f.closed ?? today, 60) : null;
            return (
              <div key={f.id} className="closed-item">
                <div className="spread" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                  <div className="fu-text">{f.text}</div>
                  <span className={`status status-${f.status}`}>{STATUS_LABEL[f.status]}</span>
                </div>
                {f.outcome && <p className="small" style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{f.outcome}</p>}
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  Said {formatDay(f.created)}
                  {f.closed ? ` · closed ${formatDay(f.closed)}` : ''}
                  {s ? ` · ${s.full} full, ${s.partial} partial, ${s.none} none` : ''}
                </div>
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}

function NewCommitment({ from, known, onAdd }: { from: string; known: string[]; onAdd: (f: FollowUp) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'once' | 'repeat'>('once');
  const [when, setWhen] = useState<When>('tomorrow');
  const [every, setEvery] = useState(1);
  const add = () => {
    const t = text.trim();
    if (!t) return;
    const ppl = detectPeople(t, known);
    onAdd(kind === 'once' ? newFollowUp(t, from, dueDate(from, when), ppl) : newHabit(t, from, every, ppl));
    setText('');
    setOpen(false);
  };
  if (!open)
    return (
      <button type="button" className="btn ghost" onClick={() => setOpen(true)}>
        + New commitment
      </button>
    );
  return (
    <div className="card strong stack">
      <h2>New commitment</h2>
      <textarea id="commit-text" className="textarea" style={{ minHeight: 88 }} autoFocus placeholder="e.g. Walk 20 minutes" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="chips" role="group" aria-label="Kind">
        <button type="button" className="chip" aria-pressed={kind === 'once'} onClick={() => setKind('once')}>
          One-time
        </button>
        <button type="button" className="chip" aria-pressed={kind === 'repeat'} onClick={() => setKind('repeat')}>
          Repeating
        </button>
      </div>
      <div className="chips" role="group" aria-label={kind === 'once' ? 'When should I ask?' : 'How often?'}>
        {kind === 'once'
          ? AGAIN_CHOICES.map((w) => (
              <button key={w} type="button" className="chip" aria-pressed={when === w} onClick={() => setWhen(w)}>
                {WHEN_LABEL[w]}
              </button>
            ))
          : REPEAT_CHOICES.map((n) => (
              <button key={n} type="button" className="chip" aria-pressed={every === n} onClick={() => setEvery(n)}>
                {repeatLabel(n)}
              </button>
            ))}
      </div>
      <div className="row">
        <button type="button" className="btn primary" onClick={add} disabled={!text.trim()}>
          Add
        </button>
        <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
