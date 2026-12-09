// Shared commitment controls: answering ones that are due, and adding new ones.

import { useState } from 'react';
import { formatDay } from '../lib/dates';
import {
  AGAIN_CHOICES,
  ADHERENCE_LABEL,
  REPEAT_CHOICES,
  WHEN_LABEL,
  calendarLink,
  describeDue,
  detectPeople,
  defaultAgain,
  dueDate,
  effectiveDue,
  newFollowUp,
  repeatLabel,
  type Answer,
  type Choice,
  type FollowUp,
  type When,
} from '../lib/followups';

export { applyAnswers, type Answer } from '../lib/followups';

const ONE_TIME: { id: Choice; label: string }[] = [
  { id: 'full', label: 'Full' },
  { id: 'partial', label: 'Partial' },
  { id: 'none', label: 'None' },
  { id: 'later', label: 'Not yet' },
  { id: 'dropped', label: 'Drop it' },
];

const REPEATING: { id: Choice; label: string }[] = [
  { id: 'full', label: 'Full' },
  { id: 'partial', label: 'Partial' },
  { id: 'none', label: 'None' },
  { id: 'habit-formed', label: "It's a habit now ✓" },
];

const isAdherence = (c?: Choice) => c === 'full' || c === 'partial' || c === 'none';

/** How one commitment went: adherence, a note, and what happens next. */
export function AnswerControls({ item, answer, onChange, keepNote }: { item: FollowUp; answer?: Answer; onChange: (a: Answer | null) => void; keepNote?: string }) {
  const a = answer;
  const choices = item.repeat ? REPEATING : ONE_TIME;
  const pick = (c: Choice) => {
    if (a?.choice === c) return onChange(null);
    // Keep an explicit "then" choice when switching between Full / Partial / None; otherwise use the default.
    const keepThen = a && isAdherence(a.choice) && isAdherence(c);
    onChange({
      choice: c,
      outcome: a?.outcome ?? '',
      later: c === 'later' ? (a?.later ?? 'in-a-week') : undefined,
      keep: keepThen ? a.keep : undefined,
      again: keepThen ? a.again : defaultAgain(c),
    });
  };
  const then = a?.keep ? 'repeat' : a?.again ? 'again' : 'close';
  const history = Object.keys(item.log ?? {}).sort();
  return (
    <>
      <div className="chips" role="group" aria-label={`How much did you stick to "${item.text}"?`}>
        {choices.map((c) => (
          <button key={c.id} type="button" className={`chip adh-${c.id}`} aria-pressed={a?.choice === c.id} onClick={() => pick(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
      {a && (isAdherence(a.choice) || a.choice === 'habit-formed') && (
        <textarea
          className="textarea"
          style={{ minHeight: 64 }}
          aria-label={`What happened with "${item.text}"?`}
          placeholder={a.choice === 'none' ? 'What got in the way? (optional)' : 'What did you do? (optional)'}
          value={a.outcome}
          onChange={(e) => onChange({ ...a, outcome: e.target.value })}
        />
      )}
      {!item.repeat && history.length > 0 && (
        <div className="tiny muted">
          So far: {history.map((d) => `${ADHERENCE_LABEL[item.log![d].a]} ${formatDay(d)}`).join(' · ')}
        </div>
      )}
      {a && isAdherence(a.choice) && !item.repeat && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="tiny muted">Then</span>
          <div className="chips" role="group" aria-label="Then">
            <button type="button" className="chip" aria-pressed={then === 'close'} onClick={() => onChange({ ...a, keep: undefined, again: undefined })}>
              Close it
            </button>
            <button type="button" className="chip" aria-pressed={then === 'again'} onClick={() => onChange({ ...a, keep: undefined, again: a.again ?? 'in-a-week' })}>
              Check again
            </button>
            <button type="button" className="chip" aria-pressed={then === 'repeat'} onClick={() => onChange({ ...a, again: undefined, keep: a.keep ?? 1 })}>
              Keep reminding me
            </button>
          </div>
          {then === 'again' && (
            <div className="chips" role="group" aria-label="Check again when?">
              {AGAIN_CHOICES.map((w) => (
                <button key={w} type="button" className="chip" aria-pressed={a.again === w} onClick={() => onChange({ ...a, again: w })}>
                  {WHEN_LABEL[w]}
                </button>
              ))}
            </div>
          )}
          {then === 'repeat' && (
            <div className="chips" role="group" aria-label="How often?">
              {REPEAT_CHOICES.map((n) => (
                <button key={n} type="button" className="chip" aria-pressed={a.keep === n} onClick={() => onChange({ ...a, keep: n })}>
                  {repeatLabel(n)}
                </button>
              ))}
            </div>
          )}
          <span className="tiny muted">
            {then === 'close'
              ? 'It moves to Closed with your answer.'
              : then === 'again'
                ? `Stays open. I'll ask again ${WHEN_LABEL[a.again!].toLowerCase()} and keep this answer in its history.`
                : (keepNote ?? 'It moves to your habit board until you mark it a habit.')}
          </span>
        </div>
      )}
      {a?.choice === 'later' && (
        <div className="chips" role="group" aria-label="Ask me again">
          {AGAIN_CHOICES.map((w) => (
            <button key={w} type="button" className="chip" aria-pressed={a.later === w} onClick={() => onChange({ ...a, later: w })}>
              Ask {WHEN_LABEL[w].toLowerCase()}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function FollowUpReview({
  items,
  answers,
  onChange,
  today,
}: {
  items: FollowUp[];
  answers: Record<string, Answer>;
  onChange: (a: Record<string, Answer>) => void;
  today: string;
}) {
  const set = (id: string, a: Answer | null) => {
    const next = { ...answers };
    if (a) next[id] = a;
    else delete next[id];
    onChange(next);
  };
  return (
    <div className="stack">
      {items.map((f) => {
        const due = effectiveDue(f, today);
        return (
          <div className="card followup" key={f.id}>
            <div className="fu-text">
              {f.text}
              {f.repeat && <span className="tag-repeat">↻ {repeatLabel(f.repeat.every).toLowerCase()}</span>}
            </div>
            <div className="tiny muted">
              {f.repeat ? `Since ${formatDay(f.repeat.start)}` : `You said this on ${formatDay(f.created)}`}
              {f.people.length ? ` · ${f.people.join(', ')}` : ''} · {due < today ? `was due ${describeDue(due, today)}` : `due ${describeDue(due, today)}`}
            </div>
            <AnswerControls item={f} answer={answers[f.id]} onChange={(a) => set(f.id, a)} />
          </div>
        );
      })}
    </div>
  );
}

/** "+ Remind me to follow up" with a text box and a when-picker. */
export function AddFollowUp({
  from,
  known,
  source,
  added,
  onAdd,
  onRemove,
  label = 'Remind me to follow up on something',
  defaultWhen = 'next-week',
}: {
  from: string;
  known: string[];
  source?: string;
  added: FollowUp[];
  onAdd: (f: FollowUp) => void;
  onRemove: (id: string) => void;
  label?: string;
  defaultWhen?: When;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [when, setWhen] = useState<When>(defaultWhen);
  const add = () => {
    if (!text.trim()) return;
    onAdd(newFollowUp(text, from, dueDate(from, when), detectPeople(text, known), source));
    setText('');
    setOpen(false);
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {added.map((f) => (
        <div key={f.id} className="notice row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
          <span className="small">
            ↪ {f.text} <span className="muted">· ask {describeDue(f.due, from)}</span>
          </span>
          <button type="button" className="link" aria-label={`Remove reminder "${f.text}"`} onClick={() => onRemove(f.id)}>
            Remove
          </button>
        </div>
      ))}
      {!open ? (
        <button type="button" className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>
          + {label}
        </button>
      ) : (
        <div className="card stack" style={{ gap: 10 }}>
          <textarea
            className="textarea"
            style={{ minHeight: 88 }}
            id="followup-text"
            autoFocus
            placeholder="e.g. Call Priya and plan the trip"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="chips" role="group" aria-label="When should I ask?">
            {AGAIN_CHOICES.map((w) => (
              <button key={w} type="button" className="chip" aria-pressed={when === w} onClick={() => setWhen(w)}>
                {WHEN_LABEL[w]}
              </button>
            ))}
          </div>
          <div className="row">
            <button type="button" className="btn sm primary" onClick={add} disabled={!text.trim()}>
              Add reminder
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CalendarLink({ f, today }: { f: FollowUp; today?: string }) {
  return (
    <a className="tiny muted" href={calendarLink(f, today)} target="_blank" rel="noreferrer noopener">
      Add to Google Calendar ↗
    </a>
  );
}
