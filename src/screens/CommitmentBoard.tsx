// The parts of the Commitments tab added with the habit board:
// - HabitWidget: your focus habits at the top of the tab
// - ReviewFlow (#commitments/review): what's due, one commitment per screen
// - HabitBoard (#commitments/habits): choose and manage your focus habits

import { useEffect, useMemo, useState } from 'react';
import type { Tab } from '../App';
import { AnswerControls, type Answer } from '../components/FollowUps';
import type { ToastState } from '../components/ui';
import { dateKey, daysBetween, formatDay, plural } from '../lib/dates';
import {
  ADHERENCE_LABEL,
  REPEAT_CHOICES,
  WHEN_LABEL,
  applyAnswer,
  describeDue,
  dueFollowUps,
  effectiveDue,
  repeatLabel,
  type FollowUp,
  type FollowUpFile,
} from '../lib/followups';
import { explainError } from '../lib/github';
import {
  HABIT_GOAL,
  MAX_SLOTS,
  addNewHabit,
  addToBoard,
  buildHabit,
  changedItems,
  dropHabit,
  emptyBoard,
  keepNote,
  move,
  recycle,
  setSlots,
  streak,
  toggleFocus,
  unpick,
} from '../lib/habitBoard';
import type { Journal, Overview } from '../lib/journal';
import { clearDraft, loadDraft, saveDraft } from '../lib/store';

type GoTo = (t: Tab, sub?: string) => void;

function LastAnswers({ f, n = 5 }: { f: FollowUp; n?: number }) {
  const days = Object.keys(f.log ?? {}).sort().slice(-n);
  if (!days.length) return null;
  return (
    <span className="mini-dots" aria-label={`Last answers: ${days.map((d) => ADHERENCE_LABEL[f.log![d].a]).join(', ')}`}>
      {days.map((d) => (
        <i key={d} className={`m-${f.log![d].a}`} />
      ))}
    </span>
  );
}

// ---------- the widget ----------

export function HabitWidget({ file, goTo }: { file: FollowUpFile; goTo: GoTo }) {
  const today = dateKey();
  const h = file.habits;
  if (!h)
    return (
      <div className="card habit-widget stack" style={{ gap: 8 }}>
        <h2>Focus habits</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Pick 3 habits to work on (up to 5). Each comes back on its own schedule. When one becomes a habit, the next one in line moves in.
        </p>
        <button className="btn primary" onClick={() => goTo('commitments', 'habits')}>
          Choose your habits
        </button>
      </div>
    );
  const byId = new Map(file.items.map((i) => [i.id, i]));
  const focus = h.focus.map((id) => byId.get(id)).filter((x): x is FollowUp => !!x);
  const built = file.items.filter((i) => i.status === 'habit').length;
  const free = h.slots - focus.length;
  return (
    <div className="card habit-widget stack" style={{ gap: 10 }}>
      <div className="spread">
        <h2>
          Focus habits · {focus.length} of {h.slots}
        </h2>
        <a className="link" href="#commitments/habits">
          Manage
        </a>
      </div>
      {focus.map((f) => {
        const s = streak(f);
        return (
          <div key={f.id} className="habit-line">
            <div className="spread" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
              <b className="small" style={{ overflowWrap: 'anywhere' }}>
                {f.text}
              </b>
              <LastAnswers f={f} />
            </div>
            <div className="meter">
              <span className="tiny muted">
                {f.repeat ? repeatLabel(f.repeat.every) : ''} · next {describeDue(effectiveDue(f, today), today)}
              </span>
              <div className="progress" aria-hidden="true">
                <b style={{ width: `${Math.min(100, (s / HABIT_GOAL) * 100)}%` }} />
              </div>
              <span className="tiny" style={{ fontWeight: 650 }}>
                {s >= HABIT_GOAL ? 'a habit?' : `${s}/${HABIT_GOAL}`}
              </span>
            </div>
          </div>
        );
      })}
      {free > 0 && (
        <a className="habit-empty" href="#commitments/habits">
          + Pick {free === 1 ? 'a habit' : 'habits'} · {plural(free, 'slot')} free
        </a>
      )}
      <div className="tiny muted">
        Up next: {h.queue.length} · Built: {built} · {HABIT_GOAL} full in a row suggests it's a habit
      </div>
    </div>
  );
}

// ---------- review, one per screen ----------

interface Draft {
  ids: string[];
  i: number;
  answers: Record<string, Answer>;
}

function summary(f: FollowUp, a: Answer): string {
  if (a.choice === 'later') return `${f.text}: ask ${WHEN_LABEL[a.later ?? 'in-a-week'].toLowerCase()}`;
  if (a.choice === 'dropped') return `${f.text}: dropped`;
  if (a.choice === 'habit-formed') return `${f.text}: it's a habit now`;
  const r = ADHERENCE_LABEL[a.choice];
  if (f.repeat) return `${f.text}: ${r.toLowerCase()}`;
  return `${f.text}: ${r.toLowerCase()}, ${a.keep ? repeatLabel(a.keep).toLowerCase() : a.again ? `check again ${WHEN_LABEL[a.again].toLowerCase()}` : 'closed'}`;
}

export function ReviewFlow({ journal, overview, onSaved, toast, goTo, only }: { journal: Journal; overview: Overview; onSaved: (f: FollowUpFile) => void; toast: (t: ToastState) => void; goTo: GoTo; only?: string }) {
  const today = dateKey();
  const file = overview.followUps;
  const draftKey = `commit-review-${today}`;
  const [d, setD] = useState<Draft>(() => {
    const ids = only ? [only] : dueFollowUps(file, today).map((f) => f.id);
    const stored = loadDraft<Draft>(draftKey);
    return stored && !only && stored.ids.join() === ids.join() ? stored : { ids, i: 0, answers: {} };
  });
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);

  useEffect(() => {
    if (!done && Object.keys(d.answers).length) saveDraft(draftKey, d);
  }, [d, done, draftKey]);

  // The file as it will be after the earlier answers, so "Keep reminding me" can say where it lands.
  const preview = useMemo(() => {
    const items = file.items.map((i) => (d.answers[i.id] && d.ids.indexOf(i.id) < d.i ? applyAnswer(i, d.answers[i.id], today) : i));
    return { ...file, items };
  }, [file, d, today]);

  if (done)
    return (
      <div className="flow">
        <div className="done">
          <div className="big" aria-hidden="true">
            ✓
          </div>
          <h1 className="title">Reviewed {d.ids.filter((id) => d.answers[id]).length}</h1>
          <div className="stack small" style={{ gap: 4, maxWidth: 440 }}>
            {done.map((l, i) => (
              <span key={i} className="muted">
                {l}
              </span>
            ))}
          </div>
        </div>
        <div className="flow-foot">
          <button className="btn primary" onClick={() => goTo('commitments')}>
            Done
          </button>
        </div>
      </div>
    );

  const f = file.items.find((x) => x.id === d.ids[d.i]);
  if (!f)
    return (
      <div className="narrow stack">
        <p className="muted">Nothing to review right now.</p>
        <button className="btn" onClick={() => goTo('commitments')}>
          Back
        </button>
      </div>
    );

  const a = d.answers[f.id];
  const last = d.i + 1 >= d.ids.length;
  const due = effectiveDue(f, today);
  const late = daysBetween(due, today);

  async function finish() {
    setSaving(true);
    try {
      const items = file.items.filter((i) => d.answers[i.id]);
      const changes = items.map((i) => applyAnswer(i, d.answers[i.id], today));
      const n = changes.length;
      const saved = await journal.saveFollowUps(changes, `commitments: ${n} reviewed · ${today}`);
      onSaved(saved);
      clearDraft(draftKey);
      const lines = d.ids.filter((id) => d.answers[id]).map((id) => summary(file.items.find((x) => x.id === id)!, d.answers[id]));
      const before = new Set(file.habits?.focus ?? []);
      for (const id of saved.habits?.focus ?? []) if (!before.has(id) && file.habits?.queue.includes(id)) lines.push(`Now in focus: ${saved.items.find((x) => x.id === id)?.text}`);
      for (const id of saved.habits?.queue ?? []) if (!file.habits?.queue.includes(id) && !before.has(id)) lines.push(`Waiting in Up next: ${saved.items.find((x) => x.id === id)?.text}`);
      setDone(lines);
    } catch (e) {
      toast({ text: explainError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flow">
      <div className="flow-top">
        <button className="iconbtn" onClick={() => (d.i === 0 ? goTo('commitments') : setD({ ...d, i: d.i - 1 }))} aria-label={d.i === 0 ? 'Close' : 'Back'}>
          {d.i === 0 ? '×' : '‹'}
        </button>
        <div className="progress" aria-hidden="true">
          <b style={{ width: `${((d.i + 1) / d.ids.length) * 100}%` }} />
        </div>
        <span className="tiny muted" style={{ minWidth: 34, textAlign: 'right' }}>
          {d.i + 1}/{d.ids.length}
        </span>
      </div>
      <div className="flow-body stack" style={{ gap: 12 }}>
        <span className="kicker">
          {f.repeat ? `Habit · ${repeatLabel(f.repeat.every).toLowerCase()}` : 'Commitment'}
          {late > 0 ? ` · ${plural(late, 'day')} late` : ' · due today'}
          {f.people.length ? ` · ${f.people.join(', ')}` : ''}
        </span>
        <h1 className="q" style={{ marginBottom: 0 }}>
          {f.text}
        </h1>
        <p className="small muted" style={{ margin: 0 }}>
          Said on {formatDay(f.created)}. How much did you stick to it? <LastAnswers f={f} />
        </p>
        <AnswerControls
          item={f}
          answer={a}
          keepNote={keepNote(preview, f.id)}
          onChange={(x) =>
            setD((cur) => {
              const answers = { ...cur.answers };
              if (x) answers[f.id] = x;
              else delete answers[f.id];
              return { ...cur, answers };
            })
          }
        />
      </div>
      <div className="flow-foot">
        <button className="btn primary" disabled={!a || saving} onClick={() => (last ? finish() : setD({ ...d, i: d.i + 1 }))}>
          {saving ? 'Saving…' : last ? (d.ids.length === 1 ? 'Save' : 'Save all') : 'Next'}
        </button>
      </div>
    </div>
  );
}

// ---------- the habit board ----------

export function HabitBoard({ journal, overview, onSaved, toast, goTo }: { journal: Journal; overview: Overview; onSaved: (f: FollowUpFile) => void; toast: (t: ToastState) => void; goTo: GoTo }) {
  const today = dateKey();
  const original = overview.followUps;
  const first = !original.habits;
  const [file, setFile] = useState<FollowUpFile>(() => (original.habits ? original : { ...original, habits: emptyBoard() }));
  const [text, setText] = useState('');
  const [every, setEvery] = useState(1);
  const [saving, setSaving] = useState(false);
  const h = file.habits!;
  const byId = new Map(file.items.map((i) => [i.id, i]));
  const onBoard = new Set([...h.focus, ...h.queue]);
  const candidates = file.items.filter((i) => i.status === 'open' && !onBoard.has(i.id)).sort((a, b) => Number(!!b.repeat) - Number(!!a.repeat) || a.created.localeCompare(b.created));
  const leftover = first ? candidates.filter((i) => i.repeat).length : 0;
  const built = file.items.filter((i) => i.status === 'habit').sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''));
  const changed = first || changedItems(original, file).length > 0 || JSON.stringify(original.habits) !== JSON.stringify(h);
  const where = h.focus.length < h.slots ? 'to focus' : 'to Up next';

  async function save() {
    setSaving(true);
    try {
      const saved = await journal.saveFollowUps(changedItems(original, file), first ? 'habits: chose focus habits' : 'habits: updated board', h);
      onSaved(saved);
      toast({ text: 'Habit board saved' });
      goTo('commitments');
    } catch (e) {
      toast({ text: explainError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  const line = (f: FollowUp) => (
    <>
      <div className="spread" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <span className="fu-text">{f.text}</span>
        <LastAnswers f={f} />
      </div>
      <div className="tiny muted">
        {f.repeat ? repeatLabel(f.repeat.every) : 'One-time'} · {streak(f)}/{HABIT_GOAL} full in a row
      </div>
    </>
  );
  const remove = (id: string) => setFile(first ? unpick(file, id) : dropHabit(file, id, today));

  return (
    <div className="narrow stack" style={{ gap: 18 }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <a href="#commitments" className="small muted" style={{ textDecoration: 'none' }}>
          ‹ Commitments
        </a>
        <h1 className="title">{first ? 'Pick your focus habits' : 'Your habit board'}</h1>
        <p className="small muted" style={{ margin: 0 }}>
          Work on a few habits at a time. Each comes back on its schedule. When one becomes a habit, the next in Up next moves in. Built habits can come back if they slip.
        </p>
      </div>

      <div className="field">
        <span className="label">How many at a time?</span>
        <div className="chips" role="group" aria-label="How many at a time?">
          {[3, 4, MAX_SLOTS].map((n) => (
            <button key={n} type="button" className="chip" aria-pressed={h.slots === n} onClick={() => setFile(setSlots(file, n, today))}>
              {n} habits
            </button>
          ))}
        </div>
      </div>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="label">
          In focus · {h.focus.length} of {h.slots}
        </h2>
        {h.focus.map((id, i) => {
          const f = byId.get(id);
          if (!f) return null;
          return (
            <div key={id} className="card stack" style={{ gap: 6, padding: 14 }}>
              {line(f)}
              <div className="row small" style={{ gap: 14 }}>
                <button type="button" className="link" disabled={i === 0} onClick={() => setFile(move(file, id, -1))} aria-label={`Move ${f.text} up`}>
                  ↑
                </button>
                <button type="button" className="link" disabled={i === h.focus.length - 1} onClick={() => setFile(move(file, id, 1))} aria-label={`Move ${f.text} down`}>
                  ↓
                </button>
                {!first && (
                  <button type="button" className="link" onClick={() => setFile(buildHabit(file, id, today))}>
                    It's a habit now
                  </button>
                )}
                <button type="button" className="link" onClick={() => setFile(toggleFocus(file, id, today))}>
                  To Up next
                </button>
                <button type="button" className="link" onClick={() => remove(id)}>
                  {first ? 'Remove' : 'Stop'}
                </button>
              </div>
            </div>
          );
        })}
        {h.focus.length < h.slots && (
          <p className="small muted" style={{ margin: 0 }}>
            {plural(h.slots - h.focus.length, 'slot')} free. Add a habit below.
          </p>
        )}
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="label">Up next · {h.queue.length}</h2>
        {h.queue.length === 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Habits added when focus is full wait here, with no reminders, until a slot frees up.
          </p>
        )}
        {h.queue.map((id, i) => {
          const f = byId.get(id);
          if (!f) return null;
          return (
            <div key={id} className="card stack" style={{ gap: 6, padding: 14 }}>
              {line(f)}
              <div className="row small" style={{ gap: 14 }}>
                <span className="tiny muted">#{i + 1}</span>
                <button type="button" className="link" disabled={i === 0} onClick={() => setFile(move(file, id, -1))} aria-label={`Move ${f.text} up`}>
                  ↑
                </button>
                <button type="button" className="link" disabled={i === h.queue.length - 1} onClick={() => setFile(move(file, id, 1))} aria-label={`Move ${f.text} down`}>
                  ↓
                </button>
                <button type="button" className="link" onClick={() => setFile(toggleFocus(file, id, today))}>
                  Into focus{h.focus.length >= h.slots ? ' (swap)' : ''}
                </button>
                <button type="button" className="link" onClick={() => remove(id)}>
                  {first ? 'Remove' : 'Stop'}
                </button>
              </div>
            </div>
          );
        })}
      </section>

      <section className="card stack">
        <h2>Add a habit</h2>
        <div className="field">
          <span className="label">How often?</span>
          <div className="chips" role="group" aria-label="How often?">
            {REPEAT_CHOICES.map((n) => (
              <button key={n} type="button" className="chip" aria-pressed={every === n} onClick={() => setEvery(n)}>
                {repeatLabel(n)}
              </button>
            ))}
          </div>
        </div>
        {candidates.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="label">From your commitments</span>
            {candidates.map((f) => (
              <button key={f.id} type="button" className="choice" onClick={() => setFile(addToBoard(file, f.id, every, today))}>
                <b>{f.text}</b>
                <span className="tiny muted">
                  {f.repeat ? `${repeatLabel(f.repeat.every)} now` : `One-time, due ${describeDue(f.due, today)}`} · add {where}
                  {f.repeat ? '' : ` · ${repeatLabel(every).toLowerCase()}`}
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="stack" style={{ gap: 8 }}>
          <span className="label">Or a new one</span>
          <textarea id="habit-text" className="textarea" style={{ minHeight: 64 }} placeholder="e.g. Walk 20 minutes" value={text} onChange={(e) => setText(e.target.value)} />
          <button
            type="button"
            className="btn"
            disabled={!text.trim()}
            onClick={() => {
              setFile(addNewHabit(file, text.trim(), every, today));
              setText('');
            }}
          >
            Add {where}
          </button>
        </div>
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="label">Built · {built.length}</h2>
        {built.length === 0 && (
          <p className="small muted" style={{ margin: 0 }}>
            Habits you mark "It's a habit now" are kept here. Bring one back if it slips.
          </p>
        )}
        {built.map((f) => (
          <div key={f.id} className="card stack" style={{ gap: 4, padding: 14 }}>
            {line(f)}
            <div className="row small" style={{ gap: 14 }}>
              <span className="tiny muted">built {f.closed ? formatDay(f.closed) : ''}</span>
              <button type="button" className="link" onClick={() => setFile(recycle(file, f.id, today))}>
                Work on it again
              </button>
            </div>
          </div>
        ))}
      </section>

      {leftover > 0 && (
        <p className="small notice" style={{ margin: 0 }}>
          {plural(leftover, 'repeating commitment')} you don't pick will wait in Up next, with no reminders, until a slot frees up.
        </p>
      )}

      <div className="flow-foot save-bar">
        <button className="btn ghost" onClick={() => goTo('commitments')} disabled={saving}>
          Cancel
        </button>
        <button className="btn primary" disabled={!changed || saving || (first && !h.focus.length)} onClick={save}>
          {saving ? 'Saving…' : 'Save board'}
        </button>
      </div>
    </div>
  );
}
