// The habit board: work on a few repeating commitments at a time.
//
// Once you choose your focus habits (3 to start, up to 5), every repeating
// commitment is either in focus or waiting in "Up next". Waiting ones get no
// reminders. When a focus habit is marked "It's a habit now" (or stopped), the
// next one in line moves in and starts counting from that day. Habits you've
// built can come back to the board if they slip.
//
// Before the board is set up, nothing changes: every repeating commitment is
// reminded as before.

import { newHabit, nextOpenDay, type FollowUp, type FollowUpFile, type Habits } from './followups';

export const DEFAULT_SLOTS = 3;
export const MAX_SLOTS = 5;
/** Full answers in a row that suggest "it's a habit now". */
export const HABIT_GOAL = 5;

export const emptyBoard = (slots = DEFAULT_SLOTS): Habits => ({ slots, focus: [], queue: [] });

const isRepeating = (i: FollowUp | undefined) => !!i && i.status === 'open' && !!i.repeat;

function setItem(file: FollowUpFile, item: FollowUp): FollowUpFile {
  return { ...file, items: file.items.map((i) => (i.id === item.id ? item : i)) };
}

/** Start a habit's schedule from `today` (when it moves into focus). */
function restart(item: FollowUp, today: string): FollowUp {
  const next = { ...item, repeat: { every: item.repeat?.every ?? 1, start: today } };
  return { ...next, due: nextOpenDay(next, today) };
}

/** Move habits from Up next into free focus slots. */
export function promote(file: FollowUpFile, today: string): FollowUpFile {
  if (!file.habits) return file;
  const focus = [...file.habits.focus];
  const queue = [...file.habits.queue];
  let out = file;
  while (focus.length < file.habits.slots && queue.length) {
    const id = queue.shift()!;
    focus.push(id);
    const item = out.items.find((i) => i.id === id);
    if (item) out = setItem(out, restart(item, today));
  }
  return { ...out, habits: { ...file.habits, focus, queue } };
}

/**
 * Keep the board in step with the commitments (run on every save): drop IDs
 * that are no longer open repeating commitments, add new repeating ones (to
 * focus if there's room, else to the end of Up next), then fill free slots.
 */
export function syncBoard(file: FollowUpFile, today: string): FollowUpFile {
  if (!file.habits) return file;
  const byId = new Map(file.items.map((i) => [i.id, i]));
  const h = file.habits;
  const focus = h.focus.filter((id) => isRepeating(byId.get(id)));
  const queue = h.queue.filter((id) => isRepeating(byId.get(id)) && !focus.includes(id));
  const onBoard = new Set([...focus, ...queue]);
  for (const i of file.items.filter((x) => isRepeating(x) && !onBoard.has(x.id)).sort((a, b) => a.created.localeCompare(b.created))) {
    if (focus.length < h.slots && !queue.length) focus.push(i.id);
    else queue.push(i.id);
  }
  return promote({ ...file, habits: { ...h, focus, queue } }, today);
}

/** Where "keep reminding me" would put this commitment. */
export function boardPreview(file: FollowUpFile, id: string): { where: 'focus' | 'queue' | 'already' | 'none'; position: number } {
  const h = file.habits;
  if (!h) return { where: 'none', position: 0 };
  if (h.focus.includes(id)) return { where: 'already', position: h.focus.indexOf(id) + 1 };
  if (h.focus.length < h.slots && !h.queue.length) return { where: 'focus', position: h.focus.length + 1 };
  return { where: 'queue', position: h.queue.length + 1 };
}

/** Full answers in a row, most recent first. */
export function streak(f: FollowUp): number {
  let n = 0;
  for (const d of Object.keys(f.log ?? {}).sort().reverse()) {
    if (f.log![d].a !== 'full') break;
    n++;
  }
  return n;
}

// ---------- editing the board (the Habits screen) ----------

/** Change how many habits you work on at once. Extras go to the front of Up next. */
export function setSlots(file: FollowUpFile, slots: number, today: string): FollowUpFile {
  const n = Math.min(MAX_SLOTS, Math.max(1, slots));
  const h = file.habits ?? emptyBoard(n);
  return promote({ ...file, habits: { slots: n, focus: h.focus.slice(0, n), queue: [...h.focus.slice(n), ...h.queue] } }, today);
}

/** Move a habit one place up or down within its list. */
export function move(file: FollowUpFile, id: string, dir: -1 | 1): FollowUpFile {
  if (!file.habits) return file;
  const h = { ...file.habits };
  for (const key of ['focus', 'queue'] as const) {
    const list = [...h[key]];
    const i = list.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) continue;
    [list[i], list[j]] = [list[j], list[i]];
    h[key] = list;
  }
  return { ...file, habits: h };
}

/** Focus → front of Up next (the next one in line takes its slot), or Up next → focus (swapping out the last focus habit when full). */
export function toggleFocus(file: FollowUpFile, id: string, today: string): FollowUpFile {
  const h = file.habits ?? emptyBoard();
  if (h.focus.includes(id)) {
    const out = promote({ ...file, habits: { ...h, focus: h.focus.filter((x) => x !== id), queue: h.queue.filter((x) => x !== id) } }, today);
    return { ...out, habits: { ...out.habits!, queue: [id, ...out.habits!.queue] } };
  }
  let focus = [...h.focus, id];
  let queue = h.queue.filter((x) => x !== id);
  if (focus.length > h.slots) {
    const out = focus[focus.length - 2];
    focus = focus.filter((x) => x !== out);
    queue = [out, ...queue];
  }
  const item = file.items.find((i) => i.id === id);
  const items = item ? setItem(file, restart(item, today)).items : file.items;
  return { ...file, items, habits: { ...h, focus, queue } };
}

/** Put a commitment on the board (focus if there's room, else Up next), making it repeat if it doesn't yet. */
export function addToBoard(file: FollowUpFile, id: string, every: number, today: string, front = false): FollowUpFile {
  const item = file.items.find((i) => i.id === id);
  if (!item) return file;
  const h = file.habits ?? emptyBoard();
  const rest = { ...h, focus: h.focus.filter((x) => x !== id), queue: h.queue.filter((x) => x !== id) };
  const withItem = setItem(file, restart({ ...item, status: 'open', closed: undefined, repeat: { every: item.repeat?.every ?? every, start: today } }, today));
  if (rest.focus.length < rest.slots) return { ...withItem, habits: { ...rest, focus: [...rest.focus, id] } };
  return { ...withItem, habits: { ...rest, queue: front ? [id, ...rest.queue] : [...rest.queue, id] } };
}

/** A brand-new habit you type in. */
export function addNewHabit(file: FollowUpFile, text: string, every: number, today: string, people: string[] = []): FollowUpFile {
  const f = newHabit(text, today, every, people);
  return addToBoard({ ...file, items: [...file.items, f] }, f.id, every, today);
}

/** Take a commitment off the board during first-time setup (it stays as it was). */
export function unpick(file: FollowUpFile, id: string): FollowUpFile {
  if (!file.habits) return file;
  return { ...file, habits: { ...file.habits, focus: file.habits.focus.filter((x) => x !== id), queue: file.habits.queue.filter((x) => x !== id) } };
}

/** "It's a habit now": moves to Built; the next one in line takes the slot. */
export function buildHabit(file: FollowUpFile, id: string, today: string): FollowUpFile {
  const item = file.items.find((i) => i.id === id);
  return item ? syncBoard(setItem(file, { ...item, status: 'habit', closed: today }), today) : file;
}

/** "Stop reminding me": off the board without building it. */
export function dropHabit(file: FollowUpFile, id: string, today: string): FollowUpFile {
  const item = file.items.find((i) => i.id === id);
  return item ? syncBoard(setItem(file, { ...item, status: 'dropped', closed: today }), today) : file;
}

/** Bring a built habit back because it slipped: first in line in Up next (or straight into focus if there's room). */
export function recycle(file: FollowUpFile, id: string, today: string): FollowUpFile {
  const item = file.items.find((i) => i.id === id);
  if (!item) return file;
  return addToBoard(file, id, item.repeat?.every ?? 1, today, true);
}

/** Items whose JSON differs between two versions of the file (what a save must write). */
export function changedItems(before: FollowUpFile, after: FollowUpFile): FollowUp[] {
  const old = new Map(before.items.map((i) => [i.id, JSON.stringify(i)]));
  return after.items.filter((i) => old.get(i.id) !== JSON.stringify(i));
}

/** The line under "Keep reminding me" once the board is set up. */
export function keepNote(file: FollowUpFile, id: string): string | undefined {
  const p = boardPreview(file, id);
  if (p.where === 'none' || p.where === 'already') return undefined;
  return p.where === 'focus'
    ? `It joins your focus habits (${p.position} of ${file.habits!.slots}).`
    : `Your focus habits are full, so it waits in Up next (#${p.position}) with no reminders until a slot frees up.`;
}
