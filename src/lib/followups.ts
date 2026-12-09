// Commitments (stored as "follow-ups"): things you said you'd do.
// - One-time: asked about once on its day, then resolved as Full / Partial / None.
// - Repeating ("keep reminding me"): asked about on every scheduled day until you
//   mark it a habit or stop it. Each day's answer is kept in `log`.
// Stored in .journal/followups.json, with a readable copy in followups.md.

import { addDays, daysBetween, formatDay, formatShort, isoWeek, weekRange } from './dates';

export type Adherence = 'full' | 'partial' | 'none';
export type FollowUpStatus = 'open' | 'done' | 'partly' | 'not-done' | 'dropped' | 'habit';

export interface Repeat {
  /** Ask every N days: 1 = daily, 7 = weekly. */
  every: number;
  /** First scheduled day. */
  start: string;
}

export interface LogEntry {
  a: Adherence;
  note?: string;
}

export interface FollowUp {
  /** Stable id; reminders made from the same answer reuse it so edits don't duplicate. */
  id: string;
  text: string;
  people: string[];
  /** Day the promise was made. */
  created: string;
  /** Next day to ask about it. */
  due: string;
  /** File it came from, if any. */
  source?: string;
  status: FollowUpStatus;
  /** What actually happened, in your words. */
  outcome?: string;
  closed?: string;
  /** How many times it was pushed back. */
  snoozed?: number;
  /** Set for repeating commitments. */
  repeat?: Repeat;
  /** Answers for each scheduled day of a repeating commitment. */
  log?: Record<string, LogEntry>;
}

/** The habit board: a few repeating commitments in focus at a time; the rest wait their turn. */
export interface Habits {
  /** How many habits to work on at once (3 to start, up to 5). */
  slots: number;
  /** Follow-up IDs being worked on now, in order. */
  focus: string[];
  /** Follow-up IDs waiting for a free slot, in order. No reminders while waiting. */
  queue: string[];
}

export interface FollowUpFile {
  version: 1;
  items: FollowUp[];
  /** Set once you choose your focus habits. */
  habits?: Habits;
}

export const FOLLOWUPS_PATH = '.journal/followups.json';
export const FOLLOWUPS_MD_PATH = 'followups.md';

export const ADHERENCE_LABEL: Record<Adherence, string> = { full: 'Full', partial: 'Partial', none: 'None' };
const CLOSE_AS: Record<Adherence, FollowUpStatus> = { full: 'done', partial: 'partly', none: 'not-done' };

export const STATUS_LABEL: Record<FollowUpStatus, string> = {
  open: 'Open',
  done: 'Full',
  partly: 'Partial',
  'not-done': 'None',
  dropped: 'Dropped',
  habit: 'Habit formed',
};

export const REPEAT_CHOICES = [1, 2, 7];
export const repeatLabel = (every: number) => (every === 1 ? 'Every day' : every === 7 ? 'Every week' : `Every ${every} days`);

export const emptyFollowUps = (): FollowUpFile => ({ version: 1, items: [] });

export function parseFollowUps(text: string | null): FollowUpFile {
  if (!text) return emptyFollowUps();
  try {
    const j = JSON.parse(text);
    if (j && Array.isArray(j.items)) {
      const items = j.items.filter((x: Partial<FollowUp>) => x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.due === 'string');
      const out: FollowUpFile = {
        version: 1,
        items: items.map((x: FollowUp) => ({
          ...x,
          people: Array.isArray(x.people) ? x.people : [],
          status: x.status ?? 'open',
          repeat: x.repeat && Number(x.repeat.every) >= 1 && typeof x.repeat.start === 'string' ? { every: Number(x.repeat.every), start: x.repeat.start } : undefined,
        })),
      };
      const h = j.habits;
      if (h && typeof h === 'object') {
        const ids = new Set(out.items.map((i) => i.id));
        const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ids.has(x)) : []);
        out.habits = { slots: typeof h.slots === 'number' ? Math.min(5, Math.max(1, Math.round(h.slots))) : 3, focus: list(h.focus), queue: list(h.queue) };
      }
      return out;
    }
  } catch {
    /* fall through */
  }
  return emptyFollowUps();
}

const byDue = (a: FollowUp, b: FollowUp) => a.due.localeCompare(b.due) || a.created.localeCompare(b.created);

export function serializeFollowUps(f: FollowUpFile): string {
  const out: FollowUpFile = { version: 1, items: [...f.items].sort(byDue) };
  if (f.habits) out.habits = f.habits;
  return JSON.stringify(out, null, 2) + '\n';
}

/** Apply new or changed follow-ups (matched by id) on top of the latest file. `habits`, when given, replaces the board. */
export function mergeFollowUps(base: FollowUpFile, changes: FollowUp[], habits?: Habits): FollowUpFile {
  const map = new Map(base.items.map((i) => [i.id, i]));
  for (const c of changes) map.set(c.id, c);
  const out: FollowUpFile = { version: 1, items: [...map.values()] };
  const h = habits ?? base.habits;
  if (h) out.habits = h;
  return out;
}

/** A habit waiting in Up next: no reminders until it gets a focus slot. */
export const isWaiting = (f: FollowUpFile, id: string) => !!f.habits?.queue.includes(id);

// ---------- repeating commitments ----------

export const isHabit = (f: FollowUp) => !!f.repeat;

/** Is `date` one of this commitment's scheduled days? */
export function isScheduled(f: FollowUp, date: string): boolean {
  if (!f.repeat) return f.due === date;
  const n = daysBetween(f.repeat.start, date);
  return n >= 0 && n % f.repeat.every === 0;
}

/** First scheduled day on or after `from` that has no answer yet. */
export function nextOpenDay(f: FollowUp, from: string): string {
  if (!f.repeat) return f.due;
  const { start, every } = f.repeat;
  let d = from <= start ? start : addDays(start, Math.ceil(daysBetween(start, from) / every) * every);
  for (let i = 0; i < 400 && f.log?.[d]; i++) d = addDays(d, every);
  return d;
}

/** When to ask next. Missed days of a repeating commitment don't pile up; they just show as gaps. */
export const effectiveDue = (f: FollowUp, today: string) => (f.repeat ? nextOpenDay(f, today) : f.due);

/** Record (or clear) one day's answer for a repeating commitment. */
export function logDay(f: FollowUp, date: string, entry: LogEntry | null, today: string): FollowUp {
  const log = { ...(f.log ?? {}) };
  if (entry) log[date] = entry;
  else delete log[date];
  const next = { ...f, log };
  return { ...next, due: nextOpenDay(next, today) };
}

/** Counts over the last `days` scheduled days up to today. */
export function habitStats(f: FollowUp, today: string, days = 15) {
  const s = { full: 0, partial: 0, none: 0, missed: 0, scheduled: 0 };
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    if (!isScheduled(f, d)) continue;
    s.scheduled++;
    const a = f.log?.[d]?.a;
    if (a) s[a]++;
    else if (d < today) s.missed++;
  }
  return s;
}

// ---------- lists ----------

/** Open follow-ups to ask about today (or overdue), oldest first. */
export const dueFollowUps = (f: FollowUpFile, today: string) =>
  f.items.filter((i) => i.status === 'open' && effectiveDue(i, today) <= today && !isWaiting(f, i.id)).sort((a, b) => effectiveDue(a, today).localeCompare(effectiveDue(b, today)));
export const upcomingFollowUps = (f: FollowUpFile, today: string) =>
  f.items.filter((i) => i.status === 'open' && !i.repeat && i.due > today).sort(byDue);
export const closedFollowUps = (f: FollowUpFile) =>
  f.items.filter((i) => i.status !== 'open').sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''));
/** One-time commitments whose day has passed without an answer. */
export const unresolvedFollowUps = (f: FollowUpFile, today: string) => f.items.filter((i) => i.status === 'open' && !i.repeat && i.due < today).sort(byDue);
export const habits = (f: FollowUpFile) => f.items.filter((i) => i.status === 'open' && i.repeat && !isWaiting(f, i.id)).sort((a, b) => a.created.localeCompare(b.created));

// ---------- answering ----------

export type Choice = Adherence | 'later' | 'dropped' | 'habit-formed';

export interface Answer {
  choice: Choice;
  outcome: string;
  /** For "later": when to ask again. */
  later?: When;
  /** After Full / Partial / None on a one-time commitment: keep it open and ask again then. */
  again?: When;
  /** After Full / Partial / None on a one-time commitment: keep reminding every N days. */
  keep?: number;
}

/** What happens after an answer, by default: Full closes it, Partial and None check again in a week. */
export const defaultAgain = (choice: Choice): When | undefined => (choice === 'partial' || choice === 'none' ? 'in-a-week' : undefined);

/** Apply one answer given on `today`. */
export function applyAnswer(item: FollowUp, a: Answer, today: string): FollowUp {
  const note = a.outcome.trim() || undefined;
  switch (a.choice) {
    case 'later':
      return { ...item, due: dueDate(today, a.later ?? 'tomorrow'), snoozed: (item.snoozed ?? 0) + 1 };
    case 'dropped':
      return { ...item, status: 'dropped', closed: today, outcome: note ?? item.outcome };
    case 'habit-formed':
      return { ...item, status: 'habit', closed: today, outcome: note ?? item.outcome };
    default: {
      const entry: LogEntry = { a: a.choice, ...(note ? { note } : {}) };
      if (item.repeat) return logDay(item, today, entry, today);
      if (a.keep) {
        const habit: FollowUp = { ...item, repeat: { every: a.keep, start: today }, log: { ...(item.log ?? {}), [today]: entry } };
        return { ...habit, due: nextOpenDay(habit, today) };
      }
      if (a.again) return { ...item, log: { ...(item.log ?? {}), [today]: entry }, due: dueDate(today, a.again), outcome: note ?? item.outcome };
      return { ...item, log: item.log && { ...item.log, [today]: entry }, status: CLOSE_AS[a.choice], outcome: note, closed: today };
    }
  }
}

export function applyAnswers(items: FollowUp[], answers: Record<string, Answer>, today: string): FollowUp[] {
  return items.filter((i) => answers[i.id]).map((i) => applyAnswer(i, answers[i.id], today));
}

// ---------- timing ----------

export type When = 'tomorrow' | 'in-a-week' | 'this-week' | 'next-week' | 'two-weeks' | 'next-month';

export const WHEN_LABEL: Record<When, string> = {
  tomorrow: 'Tomorrow',
  'in-a-week': 'In a week',
  'this-week': 'End of this week',
  'next-week': 'End of next week',
  'two-weeks': 'In two weeks',
  'next-month': 'End of next month',
};

/** The choices offered for "ask me again". */
export const AGAIN_CHOICES: When[] = ['tomorrow', 'in-a-week', 'next-week', 'next-month'];

/** Sunday that ends the week containing `date`. */
export const endOfWeek = (date: string) => weekRange(isoWeek(date).id).end;

export function dueDate(from: string, when: When): string {
  switch (when) {
    case 'tomorrow':
      return addDays(from, 1);
    case 'this-week': {
      const end = endOfWeek(from);
      return end === from ? addDays(from, 7) : end; // on Sunday, "this week" means the coming one
    }
    case 'next-week':
      return addDays(endOfWeek(from), 7);
    case 'two-weeks':
      return addDays(from, 14);
    case 'in-a-week':
      return addDays(from, 7);
    case 'next-month': {
      const [y, m] = from.split('-').map(Number);
      const last = new Date(Date.UTC(y, m + 1, 0)); // last day of the month after `from`'s
      return `${last.getUTCFullYear()}-${String(last.getUTCMonth() + 1).padStart(2, '0')}-${String(last.getUTCDate()).padStart(2, '0')}`;
    }
  }
}

/** "today", "tomorrow", "Sun 30 Nov" … */
export function describeDue(due: string, today: string): string {
  if (due === today) return 'today';
  if (due === addDays(today, 1)) return 'tomorrow';
  if (due === addDays(today, -1)) return 'yesterday';
  return formatDay(due);
}

// ---------- helpers ----------

export function newFollowUp(text: string, created: string, due: string, people: string[], source?: string, id?: string): FollowUp {
  return {
    id: id ?? `${created}-${Math.random().toString(36).slice(2, 8)}`,
    text: text.trim(),
    people,
    created,
    due,
    source,
    status: 'open',
  };
}

export function newHabit(text: string, created: string, every: number, people: string[]): FollowUp {
  const f = { ...newFollowUp(text, created, created, people), repeat: { every, start: created }, log: {} };
  return { ...f, due: nextOpenDay(f, created) };
}

/** Names from your people list that appear in the text, e.g. "Call Priya" → [Priya]. */
export function detectPeople(text: string, known: string[]): string[] {
  return known.filter((p) => new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text));
}

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

/** Link that opens Google Calendar with an all-day reminder filled in (repeating if it repeats). */
export function calendarLink(f: FollowUp, today = f.due): string {
  const due = effectiveDue(f, today);
  const d = due.replace(/-/g, '');
  const next = addDays(due, 1).replace(/-/g, '');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${f.repeat ? 'Habit' : 'Follow up'}: ${f.text}`,
    dates: `${d}/${next}`,
    details: `From your journal on ${formatShort(f.created)}. Open myjournal to note how it went.`,
  });
  if (f.repeat) params.set('recur', `RRULE:FREQ=DAILY;INTERVAL=${f.repeat.every}`);
  return `https://calendar.google.com/calendar/render?${params}`;
}

const MARK: Record<Adherence, string> = { full: '●', partial: '◐', none: '○' };

/** Human-readable followups.md, regenerated on every change. */
export function renderFollowUpsMd(f: FollowUpFile, today?: string): string {
  const open = f.items.filter((i) => i.status === 'open' && !i.repeat).sort(byDue);
  const board = f.habits;
  const byId = new Map(f.items.map((i) => [i.id, i]));
  const repeating = board
    ? board.focus.map((id) => byId.get(id)).filter((i): i is FollowUp => !!i && i.status === 'open' && !!i.repeat)
    : f.items.filter((i) => i.status === 'open' && i.repeat);
  const closed = closedFollowUps(f);
  const who = (i: FollowUp) => (i.people.length ? ` (with ${i.people.join(', ')})` : '');
  const lines = ['# Commitments', '', '_Written by myjournal. Things I said I would do, and what happened._', ''];
  lines.push(board ? `## Focus habits (${repeating.length} of ${board.slots})` : '## Repeating', '');
  if (!repeating.length) lines.push('None.');
  for (const i of repeating) {
    const days = Object.keys(i.log ?? {}).sort();
    const last = days
      .slice(-15)
      .map((d) => MARK[i.log![d].a])
      .join('');
    const counts = (['full', 'partial', 'none'] as Adherence[]).map((a) => `${days.filter((d) => i.log![d].a === a).length} ${ADHERENCE_LABEL[a].toLowerCase()}`).join(', ');
    lines.push(`- ${i.text}${who(i)}: ${repeatLabel(i.repeat!.every).toLowerCase()} since ${formatShort(i.repeat!.start)} · ${counts}${last ? ` · ${last}` : ''}`);
  }
  if (board) {
    lines.push('', '## Up next', '');
    if (!board.queue.length) lines.push('Nothing waiting.');
    board.queue.forEach((id, n) => {
      const i = byId.get(id);
      if (i) lines.push(`${n + 1}. ${i.text}${i.repeat ? ` (${repeatLabel(i.repeat.every).toLowerCase()})` : ''}`);
    });
  }
  lines.push('', '## Open', '');
  if (!open.length) lines.push('Nothing open.');
  const sofar = (i: FollowUp) => {
    const days = Object.keys(i.log ?? {}).sort();
    return days.length ? ` · so far: ${days.map((d) => `${ADHERENCE_LABEL[i.log![d].a].toLowerCase()} ${formatDay(d)}`).join(', ')}` : '';
  };
  for (const i of open) lines.push(`- [ ] ${i.text}${who(i)}: ask on ${formatShort(i.due)} · from ${formatShort(i.created)}${sofar(i)}${today && i.due < today ? ' · **unresolved**' : ''}`);
  lines.push('', '## Closed', '');
  if (!closed.length) lines.push('Nothing closed yet.');
  for (const i of closed) {
    const mark = i.status === 'done' || i.status === 'habit' ? 'x' : ' ';
    lines.push(`- [${mark}] ${i.text}${who(i)}: **${STATUS_LABEL[i.status]}**${i.closed ? ` on ${formatShort(i.closed)}` : ''}${i.outcome ? `. ${i.outcome.replace(/\s*\n\s*/g, ' ')}` : ''}`);
  }
  return lines.join('\n') + '\n';
}
