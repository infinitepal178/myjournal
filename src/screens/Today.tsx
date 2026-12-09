// Today: Direction B's guided entry, one question per screen.

import { useEffect, useMemo, useState } from 'react';
import { AddFollowUp, CalendarLink, FollowUpReview, applyAnswers, type Answer } from '../components/FollowUps';
import { Icon, MoodInput, ScaleInput, moodLabel, type ToastState } from '../components/ui';
import { addDays, dateKey, formatDay, formatShort, isoWeek, mondayOf, plural, weekday } from '../lib/dates';
import { emptyLife, gratitudePath, lifePath, type LifeNotes, type Score, type Scores } from '../lib/entries';
import { WHEN_LABEL, describeDue, detectPeople, dueDate, dueFollowUps, newFollowUp, upcomingFollowUps, type FollowUp, type FollowUpFile, type When } from '../lib/followups';
import { explainError } from '../lib/github';
import { gratitudePromptFor } from '../lib/prompts';
import { ConflictError, type DayData, type Journal, type Overview } from '../lib/journal';
import { knownPeople, streaks, type JournalIndex } from '../lib/journalIndex';
import { clearDraft, loadDraft, saveDraft } from '../lib/store';
import type { Tab } from '../App';

type Mode = 'full' | 'quick';
// 'tomorrow' is the old name of the 'next30' step; drafts saved before the change still use it.
type StepId = 'followups' | 'mood' | 'g1' | 'g2' | 'g3' | 'me' | 'relationships' | 'work' | 'next30' | 'tomorrow' | 'review';

const STEPS: Record<Mode, StepId[]> = {
  full: ['mood', 'g1', 'g2', 'g3', 'me', 'relationships', 'work', 'next30', 'review'],
  quick: ['g1', 'g2', 'g3', 'review'],
};

interface Draft {
  mode: Mode;
  step: number;
  items: string[];
  prompt: string;
  tags: string[];
  mood: Score;
  energy: Score;
  scores: Scores;
  people: string[];
  notes: LifeNotes;
  /** Steps fixed when the flow starts (follow-ups come first when any are due). */
  steps?: StepId[];
  /** How many times ↻ was tapped on the gratitude prompt. */
  promptSkip?: number;
  /** Answers to follow-ups that were due. */
  answers?: Record<string, Answer>;
  /** New reminders added while writing. */
  newFollowUps?: FollowUp[];
  /** When to check in on the "next 30 days" answer, or 'none'. */
  next30When?: When | 'none';
}

const stepsOf = (d: Draft) => d.steps ?? STEPS[d.mode];
const next30Id = (date: string) => `${date}-next30`;

const draftId = (date: string) => `day.${date}`;

const NEXT30_CHOICES: (When | 'none')[] = ['in-a-week', 'next-week', 'next-month', 'none'];

/** The follow-up the "next 30 days" answer creates, if any. */
function next30Reminder(draft: Draft, date: string): { text: string; due: string } | null {
  const text = (draft.notes.next30 ?? '').trim().replace(/\s*\n\s*/g, ' ').slice(0, 200);
  const when = draft.next30When ?? 'in-a-week';
  return text && when !== 'none' ? { text, due: dueDate(date, when) } : null;
}

function draftFrom(day: DayData, mode: Mode, prompt: string, steps: StepId[], next30When: When | 'none'): Draft {
  const l = day.life ?? emptyLife(day.date);
  const items = [...(day.gratitude?.items ?? [])];
  while (items.length < 3) items.push('');
  return {
    mode,
    step: 0,
    items,
    prompt: day.gratitude?.prompt ?? prompt,
    tags: day.gratitude?.tags ?? [],
    mood: l.mood,
    energy: l.energy,
    scores: { ...l.scores },
    people: [...l.people],
    notes: { ...l.notes },
    steps,
    promptSkip: 0,
    answers: {},
    newFollowUps: [],
    next30When,
  };
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Still up?' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
}

interface Props {
  journal: Journal;
  overview: Overview;
  date: string;
  setDate: (d: string) => void;
  onSaved: (day: DayData, index: JournalIndex, followUps: FollowUpFile | null) => void;
  onFollowUps: (f: FollowUpFile) => void;
  toast: (t: ToastState) => void;
  goTo: (t: Tab) => void;
  /** Hides the tab bar while answering questions. */
  onFocusMode: (on: boolean) => void;
}

export function Today({ journal, overview, date, setDate, onSaved, onFollowUps, toast, goTo, onFocusMode }: Props) {
  const today = dateKey();
  const [day, setDay] = useState<DayData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<'home' | 'flow' | 'done'>('home');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [draftTick, setDraftTick] = useState(0);
  const [reload, setReload] = useState(0);
  const [homeAnswers, setHomeAnswers] = useState<Record<string, Answer>>({});
  const [savingFollowUps, setSavingFollowUps] = useState(false);
  const [justAdded, setJustAdded] = useState<FollowUp[]>([]);

  useEffect(() => {
    onFocusMode(view === 'flow');
    return () => onFocusMode(false);
  }, [view, onFocusMode]);

  useEffect(() => {
    let live = true;
    setDay(null);
    setLoadError(null);
    setView('home');
    setDraft(null);
    journal
      .loadDay(date)
      .then((d) => live && setDay(d))
      .catch((e) => live && setLoadError(explainError(e)));
    return () => {
      live = false;
    };
  }, [journal, date, reload]);

  // Autosave the draft on this device while writing.
  useEffect(() => {
    if (draft && view === 'flow') saveDraft(draftId(date), draft);
  }, [draft, view, date]);

  const stored = useMemo(() => (view === 'home' ? loadDraft<Draft>(draftId(date)) : null), [date, view, draftTick]);
  const people = useMemo(() => knownPeople(overview.index, overview.config.people), [overview]);

  if (loadError)
    return (
      <div className="narrow stack">
        <div className="notice danger">{loadError}</div>
        <button className="btn" onClick={() => setReload((r) => r + 1)}>
          Try again
        </button>
      </div>
    );
  if (!day) return <div className="center muted">Loading {formatDay(date)}…</div>;

  const due = date === today ? dueFollowUps(overview.followUps, today) : [];
  const existingNext30 = overview.followUps.items.find((f) => f.id === next30Id(date));

  const start = (mode: Mode) => {
    const steps: StepId[] = mode === 'full' && due.length ? ['followups', ...STEPS[mode]] : STEPS[mode];
    const when: When | 'none' = existingNext30 && existingNext30.status !== 'open' ? 'none' : 'in-a-week';
    setDraft(draftFrom(day, mode, gratitudePromptFor(overview.config, date), steps, when));
    setConflict(false);
    setView('flow');
  };

  async function save(force = false) {
    if (!day || !draft) return;
    const items = draft.items.map((s) => s.trim()).filter(Boolean);
    const parts: Parameters<Journal['saveDay']>[1] = {};
    if (items.length) parts.gratitude = { date, items, prompt: draft.items[2]?.trim() ? draft.prompt : undefined, tags: draft.tags };
    if (draft.mode === 'full')
      parts.life = {
        ...(day.life ?? emptyLife(date)),
        date,
        mood: draft.mood,
        energy: draft.energy,
        scores: draft.scores,
        people: draft.people,
        notes: draft.notes,
      };
    if (!parts.gratitude && !parts.life) {
      toast({ text: 'Write at least one thing before saving.', error: true });
      return;
    }
    // Follow-ups: answers to due ones, new reminders, and the "next 30 days" answer.
    const changes: FollowUp[] = [...applyAnswers(due, draft.answers ?? {}, today), ...(draft.newFollowUps ?? [])];
    const next30 = next30Reminder(draft, date);
    if (draft.mode === 'full' && (!existingNext30 || existingNext30.status === 'open')) {
      if (next30)
        changes.push({
          ...newFollowUp(next30.text, date, next30.due, detectPeople(next30.text, people), lifePath(date), next30Id(date)),
          ...(existingNext30 ? { created: existingNext30.created, log: existingNext30.log, snoozed: existingNext30.snoozed } : {}),
        });
      else if (existingNext30) changes.push({ ...existingNext30, status: 'dropped', closed: today });
    }
    setSaving(true);
    setConflict(false);
    try {
      const r = await journal.saveDay(day, parts, force, changes);
      clearDraft(draftId(date));
      setDay(r.day);
      onSaved(r.day, r.index, r.followUps);
      setJustAdded(changes.filter((c) => c.status === 'open' && !due.some((d) => d.id === c.id)));
      setView('done');
    } catch (e) {
      if (e instanceof ConflictError) setConflict(true);
      else toast({ text: explainError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  // ---------- flow ----------
  if (view === 'flow' && draft) {
    const steps = stepsOf(draft);
    const id = steps[draft.step];
    const last = draft.step === steps.length - 1;
    const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
    const setItem = (i: number, v: string) => set({ items: draft.items.map((x, j) => (j === i ? v : x)) });
    const go = (n: number) => {
      if (n < 0) return setView('home');
      set({ step: Math.min(n, steps.length - 1) });
      window.scrollTo(0, 0);
    };
    const isToday = date === today;

    return (
      <div className="narrow flow">
        <div className="flow-top">
          <button className="iconbtn" aria-label="Back" onClick={() => go(draft.step - 1)}>
            ‹
          </button>
          <div className="progress" aria-hidden="true">
            <b style={{ width: `${((draft.step + 1) / steps.length) * 100}%` }} />
          </div>
          <span className="mono muted">
            {draft.step + 1}/{steps.length}
          </span>
          <button className="iconbtn" aria-label="Close and keep draft" onClick={() => setView('home')}>
            ×
          </button>
        </div>

        <div className="flow-body" key={id}>
          {id === 'followups' && (
            <div className="stack">
              <span className="kicker">Follow-up{due.length > 1 ? `s · ${due.length}` : ''}</span>
              <h1 className="q">{due.length > 1 ? 'You said you would do these. How did they go?' : 'You said you would do this. How did it go?'}</h1>
              <FollowUpReview items={due} answers={draft.answers ?? {}} onChange={(answers) => set({ answers })} today={today} />
            </div>
          )}

          {id === 'mood' && (
            <div className="stack">
              <span className="kicker">Check-in · {formatDay(date)}</span>
              <h1 className="q">How was {isToday ? 'today' : 'that day'}, overall?</h1>
              <MoodInput value={draft.mood} onChange={(mood) => set({ mood })} />
              <span className="kicker" style={{ marginTop: 18 }}>
                Energy
              </span>
              <ScaleInput label="Energy" value={draft.energy} onChange={(energy) => set({ energy })} low="drained" high="buzzing" />
            </div>
          )}

          {(id === 'g1' || id === 'g2' || id === 'g3') && (
            <div className="stack">
              <span className="kicker">Gratitude · {Number(id[1])} of 3</span>
              <h1 className="q">
                {id === 'g1'
                  ? `What's one thing you're grateful for ${isToday ? 'today' : 'that day'}?`
                  : id === 'g2'
                    ? 'And another?'
                    : draft.prompt}
              </h1>
              <textarea
                id={`gratitude-${id}`}
                className="textarea"
                autoFocus
                placeholder="Start typing…"
                value={draft.items[Number(id[1]) - 1]}
                onChange={(e) => setItem(Number(id[1]) - 1, e.target.value)}
              />
              {id === 'g1' && <p className="small muted">Big or small. A person, a moment, something you usually overlook.</p>}
              {id === 'g3' && (
                <div className="spread small muted">
                  <span>Today's prompt. It changes every day.</span>
                  <button
                    type="button"
                    className="btn sm ghost"
                    aria-label="Show a different prompt"
                    onClick={() => {
                      const skip = (draft.promptSkip ?? 0) + 1;
                      set({ promptSkip: skip, prompt: gratitudePromptFor(overview.config, date, skip) });
                    }}
                  >
                    ↻ Another prompt
                  </button>
                </div>
              )}
            </div>
          )}

          {id === 'me' && (
            <div className="stack">
              <span className="kicker">Life · Me</span>
              <h1 className="q">How are you doing: body, mind, energy?</h1>
              <ScaleInput label="Me" value={draft.scores.me} onChange={(me) => set({ scores: { ...draft.scores, me } })} low="struggling" high="thriving" />
              <textarea id="notes-me" className="textarea" placeholder="A line or two (optional)" value={draft.notes.me} onChange={(e) => set({ notes: { ...draft.notes, me: e.target.value } })} />
            </div>
          )}

          {id === 'relationships' && (
            <div className="stack">
              <span className="kicker">Life · Relationships</span>
              <h1 className="q">Who did you connect with?</h1>
              <PeoplePicker known={people} value={draft.people} onChange={(p) => set({ people: p })} />
              <ScaleInput
                label="Relationships"
                value={draft.scores.relationships}
                onChange={(relationships) => set({ scores: { ...draft.scores, relationships } })}
                low="disconnected"
                high="close"
              />
              <textarea
                id="notes-relationships"
                className="textarea"
                placeholder="Anything to remember or follow up on?"
                value={draft.notes.relationships}
                onChange={(e) => set({ notes: { ...draft.notes, relationships: e.target.value } })}
              />
              <AddFollowUp
                from={date}
                known={people}
                source={lifePath(date)}
                added={draft.newFollowUps ?? []}
                onAdd={(f) => set({ newFollowUps: [...(draft.newFollowUps ?? []), f] })}
                onRemove={(fid) => set({ newFollowUps: (draft.newFollowUps ?? []).filter((x) => x.id !== fid) })}
                label="Plan to do something for someone? Remind me"
              />
            </div>
          )}

          {id === 'work' && (
            <div className="stack">
              <span className="kicker">Life · Work</span>
              <h1 className="q">One win, one friction.</h1>
              <ScaleInput label="Work" value={draft.scores.work} onChange={(work) => set({ scores: { ...draft.scores, work } })} low="rough" high="great" />
              <textarea id="notes-work" className="textarea" placeholder={'Win: …\nFriction: …'} value={draft.notes.work} onChange={(e) => set({ notes: { ...draft.notes, work: e.target.value } })} />
              <AddFollowUp
                from={date}
                known={people}
                source={lifePath(date)}
                added={draft.newFollowUps ?? []}
                onAdd={(f) => set({ newFollowUps: [...(draft.newFollowUps ?? []), f] })}
                onRemove={(fid) => set({ newFollowUps: (draft.newFollowUps ?? []).filter((x) => x.id !== fid) })}
                label="Committed to something? Remind me to check"
              />
            </div>
          )}

          {(id === 'next30' || id === 'tomorrow') && (
            <div className="stack">
              <span className="kicker">The next 30 days</span>
              <h1 className="q">What would make the next 30 days good?</h1>
              <textarea
                id="notes-next30"
                className="textarea"
                autoFocus
                placeholder="A goal, a habit, a conversation, something to finish…"
                value={draft.notes.next30 ?? ''}
                onChange={(e) => set({ notes: { ...draft.notes, next30: e.target.value } })}
              />
              <span className="label" style={{ marginTop: 6 }}>
                Check in with me
              </span>
              <div className="chips" role="group" aria-label="Check in with me">
                {NEXT30_CHOICES.map((w) => (
                  <button key={w} type="button" className="chip" aria-pressed={(draft.next30When ?? 'in-a-week') === w} onClick={() => set({ next30When: w })}>
                    {w === 'none' ? "Don't" : WHEN_LABEL[w]}
                  </button>
                ))}
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                {(draft.next30When ?? 'in-a-week') === 'none'
                  ? "I won't follow up on this one."
                  : `I'll ask how it's going on ${formatDay(dueDate(date, (draft.next30When ?? 'in-a-week') as When))}. You can then close it or set the next check-in.`}
              </p>
            </div>
          )}

          {id === 'review' && (
            <Review
              draft={draft}
              date={date}
              conflict={conflict}
              onReload={() => {
                clearDraft(draftId(date));
                setReload((r) => r + 1);
              }}
              onForce={() => save(true)}
              onEdit={(step) => set({ step })}
              answered={Object.keys(draft.answers ?? {}).length}
              reminders={[
                ...(draft.mode === 'full' && next30Reminder(draft, date) ? [next30Reminder(draft, date)!] : []),
                ...(draft.newFollowUps ?? []),
              ]}
            />
          )}
        </div>

        <div className="flow-foot">
          {!last && (
            <button className="btn ghost" onClick={() => go(draft.step + 1)}>
              Skip
            </button>
          )}
          <button className="btn primary" disabled={saving} onClick={() => (last ? save() : go(draft.step + 1))}>
            {last ? (saving ? 'Saving…' : 'Save to GitHub') : 'Next'}
          </button>
        </div>
      </div>
    );
  }

  const { current, best } = streaks(overview.written, today);

  // ---------- done ----------
  if (view === 'done')
    return (
      <div className="narrow done">
        <div className="big">{current}</div>
        <div style={{ fontWeight: 700, fontSize: 18 }}>day streak{current === best && current > 1 ? ' · your best yet' : ''}</div>
        <p className="muted" style={{ margin: '4px 0 18px' }}>
          Saved to your repo. {date === today ? 'See you tomorrow.' : `${formatDay(date)} is filled in.`}
        </p>
        {justAdded.length > 0 && (
          <div className="card stack" style={{ width: '100%', textAlign: 'left', gap: 8, marginBottom: 12 }}>
            <span className="label">I'll ask you about</span>
            {justAdded.map((f) => (
              <div key={f.id}>
                <div className="small">
                  {f.text} <span className="muted">· {describeDue(f.due, today)}</span>
                </div>
                <CalendarLink f={f} />
              </div>
            ))}
          </div>
        )}
        <div className="stack" style={{ width: '100%' }}>
          <button className="btn wide" onClick={() => goTo('history')}>
            See it in History
          </button>
          <button className="btn ghost wide" onClick={() => setView('home')}>
            Back to Today
          </button>
        </div>
      </div>
    );

  // ---------- home ----------
  const monday = mondayOf(today);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const hasEntry = !!(day.gratitude || day.life);
  const isToday = date === today;
  const weekId = isoWeek(today).id;
  const checkinDue = weekday(today) >= 5 && !overview.weeklies.has(weekId);

  return (
    <div className="narrow stack" style={{ gap: 24 }}>
      <a href="#settings" className="gear" aria-label="Settings">
        <Icon name="settings" />
      </a>
      <div className="page-head" style={{ marginBottom: 0, paddingRight: 48 }}>
        <span className="kicker">
          {formatDay(date)}
          {isToday ? ' · today' : ''}
        </span>
        <h1 className="title">
          {isToday ? greeting() : `Writing for ${formatDay(date)}`}
          {!hasEntry && isToday && (
            <>
              <br />
              Two minutes tonight?
            </>
          )}
        </h1>
      </div>

      <div className="week" aria-label="This week">
        {week.map((d) => (
          <button
            key={d}
            className={[overview.written.has(d) && 'written', d === today && 'today', d === date && 'sel'].filter(Boolean).join(' ')}
            disabled={d > today}
            onClick={() => setDate(d)}
            aria-label={`${formatDay(d)}${overview.written.has(d) ? ', written' : ''}`}
          >
            <i aria-hidden="true">{overview.written.has(d) ? '✓' : ''}</i>
            <span>{'MTWTFSS'[weekday(d)]}</span>
          </button>
        ))}
      </div>

      {due.length > 0 && !stored && (
        <div className="card strong stack">
          <div>
            <div style={{ fontWeight: 700, fontSize: 17 }}>
              {due.length === 1 ? 'A follow-up is due' : `${due.length} follow-ups are due`}
            </div>
            <div className="small muted">You said you'd do {due.length === 1 ? 'this' : 'these'}. How did it go?</div>
          </div>
          <FollowUpReview items={due} answers={homeAnswers} onChange={setHomeAnswers} today={today} />
          {Object.keys(homeAnswers).length > 0 && (
            <button
              className="btn primary"
              disabled={savingFollowUps}
              onClick={async () => {
                setSavingFollowUps(true);
                try {
                  const file = await journal.saveFollowUps(applyAnswers(due, homeAnswers, today));
                  onFollowUps(file);
                  setHomeAnswers({});
                  toast({ text: 'Follow-ups saved' });
                } catch (e) {
                  toast({ text: explainError(e), error: true });
                } finally {
                  setSavingFollowUps(false);
                }
              }}
            >
              {savingFollowUps ? 'Saving…' : 'Save follow-ups'}
            </button>
          )}
          <span className="tiny muted">Or answer them as the first step of your full check-in.</span>
        </div>
      )}

      {stored && (
        <div className="card strong stack">
          <div>
            <div style={{ fontWeight: 700, fontSize: 17 }}>Continue where you left off</div>
            <div className="small muted">
              Unsaved {stored.mode === 'full' ? 'full check-in' : 'gratitude'} on this device · step {stored.step + 1} of {stepsOf(stored).length}
            </div>
          </div>
          <div className="row">
            <button
              className="btn primary"
              onClick={() => {
                setDraft(stored);
                setView('flow');
              }}
            >
              Continue
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                clearDraft(draftId(date));
                setDraftTick((t) => t + 1);
              }}
            >
              Discard draft
            </button>
          </div>
        </div>
      )}

      {hasEntry ? (
        <div className="card stack">
          <div className="spread">
            <div style={{ fontWeight: 700, fontSize: 17 }}>✓ Saved for {isToday ? 'today' : formatDay(date)}</div>
          </div>
          {day.gratitude && (
            <ol className="glist" style={{ paddingLeft: 20 }}>
              {day.gratitude.items.map((g, i) => (
                <li key={i}>{g}</li>
              ))}
            </ol>
          )}
          {day.life && (
            <div className="small muted">
              mood {moodLabel(day.life.mood)} · me {day.life.scores.me ?? '–'} · relationships {day.life.scores.relationships ?? '–'} · work {day.life.scores.work ?? '–'}
            </div>
          )}
          <div className="row">
            <button className="btn sm" onClick={() => start('full')}>
              {day.life ? 'Edit check-in' : 'Add the full check-in'}
            </button>
            <button className="btn sm ghost" onClick={() => start('quick')}>
              Edit gratitude
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="card strong stack">
            <div>
              <div style={{ fontWeight: 700, fontSize: 17 }}>Full check-in</div>
              <div className="small muted">Mood · 3 gratitudes · me, relationships, work · about 4 min</div>
            </div>
            <button className="btn primary wide" onClick={() => start('full')}>
              Start
            </button>
          </div>
          <div className="card stack">
            <div>
              <div style={{ fontWeight: 700, fontSize: 17 }}>Just gratitude</div>
              <div className="small muted">Three lines and you're done · about 1 min · counts for your streak</div>
            </div>
            <button className="btn wide" onClick={() => start('quick')}>
              Quick entry
            </button>
          </div>
        </>
      )}

      {checkinDue && (
        <div className="card stack">
          <div>
            <div style={{ fontWeight: 700 }}>Your weekly check-in is ready</div>
            <div className="small muted">Five prompts about week {isoWeek(today).week}, with your week's entries alongside.</div>
          </div>
          <button className="btn sm" onClick={() => goTo('checkin')}>
            Open weekly check-in
          </button>
        </div>
      )}

      {upcomingFollowUps(overview.followUps, today).length > 0 && (
        <a href="#commitments" className="small muted">
          {upcomingFollowUps(overview.followUps, today).length} follow-up{upcomingFollowUps(overview.followUps, today).length === 1 ? '' : 's'} coming up, next{' '}
          {describeDue(upcomingFollowUps(overview.followUps, today)[0].due, today)} ›
        </a>
      )}

      <div className="spread small muted">
        <span>
          {current ? `${plural(current, 'day')} in a row` : 'Write today to start a streak'}
          {best > current ? ` · best ${best}` : ''}
        </span>
        <label className="row" style={{ gap: 6 }}>
          Other day
          <input
            type="date"
            className="input"
            style={{ width: 'auto', padding: '6px 8px', fontSize: 14 }}
            max={today}
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
      </div>
    </div>
  );
}

function PeoplePicker({ known, value, onChange }: { known: string[]; value: string[]; onChange: (p: string[]) => void }) {
  const [adding, setAdding] = useState('');
  const all = Array.from(new Set([...known, ...value]));
  const toggle = (p: string) => onChange(value.includes(p) ? value.filter((x) => x !== p) : [...value, p]);
  const add = () => {
    const name = adding.trim();
    if (name && !value.includes(name)) onChange([...value, name]);
    setAdding('');
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {all.length > 0 && (
        <div className="chips">
          {all.map((p) => (
            <button key={p} type="button" className="chip" aria-pressed={value.includes(p)} onClick={() => toggle(p)}>
              {p}
            </button>
          ))}
        </div>
      )}
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input
          id="add-person"
          className="input"
          placeholder="Add a person"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn ghost" onClick={add} disabled={!adding.trim()}>
          Add
        </button>
      </div>
    </div>
  );
}

function Review({
  draft,
  date,
  conflict,
  onReload,
  onForce,
  onEdit,
  answered,
  reminders,
}: {
  draft: Draft;
  date: string;
  conflict: boolean;
  onReload: () => void;
  onForce: () => void;
  onEdit: (step: number) => void;
  answered: number;
  reminders: { text: string; due: string }[];
}) {
  const items = draft.items.map((s) => s.trim()).filter(Boolean);
  const steps = stepsOf(draft);
  const at = (id: StepId) => steps.indexOf(id);
  return (
    <div className="review">
      <span className="kicker">Review · {formatShort(date)}</span>
      <h1 className="q" style={{ fontSize: 22, marginBottom: 6 }}>
        Looks good?
      </h1>
      {conflict && (
        <div className="notice danger stack" style={{ gap: 8 }}>
          <span>This day was changed on GitHub or another device after you opened it here.</span>
          <div className="row">
            <button className="btn sm" onClick={onReload}>
              Load the newer version
            </button>
            <button className="btn sm danger" onClick={onForce}>
              Save mine anyway
            </button>
          </div>
        </div>
      )}
      <div className="card">
        <div className="spread">
          <span className="label">Gratitude</span>
          <button className="link" onClick={() => onEdit(at('g1'))}>
            Edit
          </button>
        </div>
        {items.length ? (
          <ol>
            {items.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ol>
        ) : (
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            Nothing written. Gratitude won't be saved.
          </p>
        )}
      </div>
      {draft.mode === 'full' && (
        <div className="card">
          <div className="spread">
            <span className="label">Life</span>
            <button className="link" onClick={() => onEdit(at('mood'))}>
              Edit
            </button>
          </div>
          <div className="small" style={{ marginTop: 4 }}>
            mood {moodLabel(draft.mood)} · energy {draft.energy ?? '–'} · me {draft.scores.me ?? '–'} · relationships {draft.scores.relationships ?? '–'} · work {draft.scores.work ?? '–'}
          </div>
          {draft.people.length > 0 && <div className="small muted">with {draft.people.join(', ')}</div>}
          {draft.notes.next30 && <div className="small muted">Next 30 days: {draft.notes.next30}</div>}
        </div>
      )}
      {(answered > 0 || reminders.length > 0) && (
        <div className="card">
          <div className="spread">
            <span className="label">Follow-ups</span>
          </div>
          {answered > 0 && <div className="small" style={{ marginTop: 4 }}>{answered === 1 ? '1 follow-up answered' : `${answered} follow-ups answered`}</div>}
          {reminders.map((r, i) => (
            <div key={i} className="small" style={{ marginTop: 4 }}>
              ↪ {r.text} <span className="muted">· I'll ask {describeDue(r.due, date)}</span>
            </div>
          ))}
        </div>
      )}
      <span className="kicker" style={{ marginTop: 6 }}>
        Will save to your repo
      </span>
      <div className="files">
        {items.length > 0 && <div>{gratitudePath(date)}</div>}
        {draft.mode === 'full' && <div>{lifePath(date)}</div>}
        <div>.journal/index.json</div>
        {(answered > 0 || reminders.length > 0) && <div>followups.md + .journal/followups.json</div>}
      </div>
    </div>
  );
}
