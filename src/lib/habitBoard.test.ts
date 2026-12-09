import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS test helper
import { createFakeGitHub } from '../../tests/fake-github.mjs';
import { applyAnswer, dueFollowUps, habits, newFollowUp, newHabit, parseFollowUps, renderFollowUpsMd, serializeFollowUps, type FollowUpFile } from './followups';
import { GitHub } from './github';
import {
  addNewHabit,
  addToBoard,
  boardPreview,
  buildHabit,
  dropHabit,
  emptyBoard,
  move,
  recycle,
  setSlots,
  streak,
  syncBoard,
  toggleFocus,
  unpick,
} from './habitBoard';
import { Journal } from './journal';

// Made-up commitments.
const T = '2026-12-09';
const habit = (id: string, text: string, every = 1, created = '2026-12-01') => ({ ...newHabit(text, created, every, []), id });
const once = (id: string, text: string, due = T) => newFollowUp(text, '2026-12-01', due, [], undefined, id);
const ids = (f: FollowUpFile) => f.habits && { slots: f.habits.slots, focus: f.habits.focus, queue: f.habits.queue };

describe('habit board', () => {
  it('changes nothing until you set it up', () => {
    const f: FollowUpFile = { version: 1, items: [habit('a', 'Walk'), habit('b', 'Bed by 11')] };
    expect(syncBoard(f, T)).toBe(f);
    expect(habits(f).map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('keeps a few in focus; the rest wait in Up next with no reminders', () => {
    let f: FollowUpFile = { version: 1, items: [habit('a', 'Walk'), habit('b', 'Bed by 11'), habit('c', 'Read 10 pages'), habit('d', 'No phone at dinner')], habits: emptyBoard(3) };
    f = syncBoard(f, T);
    expect(ids(f)).toEqual({ slots: 3, focus: ['a', 'b', 'c'], queue: ['d'] });
    expect(dueFollowUps(f, '2026-12-20').map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(habits(f).map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(renderFollowUpsMd(f)).toContain('## Focus habits (3 of 3)');
    expect(renderFollowUpsMd(f)).toContain('## Up next\n\n1. No phone at dinner (every day)');
  });

  it('building or stopping a habit moves the next one in, starting today', () => {
    let f: FollowUpFile = syncBoard({ version: 1, items: [habit('a', 'A'), habit('b', 'B'), habit('c', 'C', 2)], habits: emptyBoard(2) }, T);
    f = buildHabit(f, 'a', T);
    expect(f.items.find((i) => i.id === 'a')).toMatchObject({ status: 'habit', closed: T });
    expect(ids(f)).toEqual({ slots: 2, focus: ['b', 'c'], queue: [] });
    expect(f.items.find((i) => i.id === 'c')).toMatchObject({ repeat: { every: 2, start: T }, due: T });
    f = dropHabit(f, 'b', T);
    expect(ids(f)).toEqual({ slots: 2, focus: ['c'], queue: [] });
  });

  it('answering "It\'s a habit now" anywhere frees the slot on the next save', () => {
    let f: FollowUpFile = syncBoard({ version: 1, items: [habit('a', 'A'), habit('b', 'B')], habits: emptyBoard(1) }, T);
    f = { ...f, items: f.items.map((i) => (i.id === 'a' ? applyAnswer(i, { choice: 'habit-formed', outcome: '' }, T) : i)) };
    expect(ids(syncBoard(f, T))).toEqual({ slots: 1, focus: ['b'], queue: [] });
  });

  it('"Keep reminding me" puts a commitment on the board: focus if there is room, else Up next', () => {
    let f: FollowUpFile = syncBoard({ version: 1, items: [habit('a', 'A'), once('x', 'Call the bank'), once('y', 'Plan the trip')], habits: emptyBoard(2) }, T);
    expect(boardPreview(f, 'x')).toEqual({ where: 'focus', position: 2 });
    const keep = (id: string) => (f = syncBoard({ ...f, items: f.items.map((i) => (i.id === id ? applyAnswer(i, { choice: 'full', outcome: '', keep: 7 }, T) : i)) }, T));
    keep('x');
    expect(ids(f)).toEqual({ slots: 2, focus: ['a', 'x'], queue: [] });
    expect(boardPreview(f, 'y')).toEqual({ where: 'queue', position: 1 });
    keep('y');
    expect(ids(f)).toEqual({ slots: 2, focus: ['a', 'x'], queue: ['y'] });
  });

  it('edits the board: slots, order, swap, unpick, recycle, new habits', () => {
    let f: FollowUpFile = syncBoard({ version: 1, items: [habit('a', 'A'), habit('b', 'B'), habit('c', 'C'), once('x', 'Write daily')], habits: emptyBoard(3) }, T);
    f = setSlots(f, 2, T);
    expect(ids(f)).toEqual({ slots: 2, focus: ['a', 'b'], queue: ['c'] });
    f = setSlots(f, 3, T);
    expect(ids(f)).toEqual({ slots: 3, focus: ['a', 'b', 'c'], queue: [] });
    f = move(f, 'c', -1);
    expect(f.habits!.focus).toEqual(['a', 'c', 'b']);
    f = addToBoard(f, 'x', 2, T);
    expect(ids(f)).toEqual({ slots: 3, focus: ['a', 'c', 'b'], queue: ['x'] });
    expect(f.items.find((i) => i.id === 'x')?.repeat).toEqual({ every: 2, start: T });
    f = toggleFocus(f, 'x', T); // full: the last focus habit swaps out
    expect(ids(f)).toEqual({ slots: 3, focus: ['a', 'c', 'x'], queue: ['b'] });
    f = toggleFocus(f, 'a', T); // out of focus: b moves in, a is first in line
    expect(ids(f)).toEqual({ slots: 3, focus: ['c', 'x', 'b'], queue: ['a'] });
    f = buildHabit(f, 'c', T);
    expect(f.habits!.focus).toEqual(['x', 'b', 'a']);
    f = recycle(f, 'c', T); // a built habit that slipped comes back first in line
    expect(f.items.find((i) => i.id === 'c')).toMatchObject({ status: 'open', closed: undefined });
    expect(f.habits!.queue).toEqual(['c']);
    f = unpick(f, 'c');
    expect(f.habits!.queue).toEqual([]);
    f = addNewHabit(setSlots(f, 4, T), 'Stretch 5 minutes', 1, T);
    expect(f.habits!.focus).toHaveLength(4);
  });

  it('counts full answers in a row', () => {
    const h = { ...habit('a', 'A'), log: { '2026-12-05': { a: 'none' as const }, '2026-12-06': { a: 'full' as const }, '2026-12-07': { a: 'full' as const } } };
    expect(streak(h)).toBe(2);
    expect(streak(habit('b', 'B'))).toBe(0);
  });

  it('round-trips the board and ignores bad entries', () => {
    const f = syncBoard({ version: 1, items: [habit('a', 'A'), habit('b', 'B')], habits: emptyBoard(1) }, T);
    expect(parseFollowUps(serializeFollowUps(f)).habits).toEqual(f.habits);
    expect(parseFollowUps('{"items":[{"id":"x","text":"t","due":"2026-01-01"}],"habits":{"slots":9,"focus":["x","ghost"]}}').habits).toEqual({ slots: 5, focus: ['x'], queue: [] });
  });

  it('saves the board and keeps it in step on later saves', async () => {
    const fake = createFakeGitHub();
    const j = new Journal(new GitHub('me', 'myjournal-data', 'tok', fake.fetch), 'main', 'https://github.com/me/myjournal-data');
    const a = habit('a', 'Walk');
    const b = habit('b', 'Bed by 11');
    await j.saveFollowUps([a, b]);
    expect(parseFollowUps(fake.file('.journal/followups.json')).habits).toBeUndefined();
    const chosen = await j.saveFollowUps([], 'habits: chose focus habits', { slots: 1, focus: ['b'], queue: [] });
    expect(chosen.habits).toEqual({ slots: 1, focus: ['b'], queue: ['a'] }); // the unpicked one waits
    const built = await j.saveFollowUps([{ ...chosen.items.find((i) => i.id === 'b')!, status: 'habit', closed: T }]);
    expect(built.habits).toEqual({ slots: 1, focus: ['a'], queue: [] });
    expect(fake.file('followups.md')).toContain('## Focus habits (1 of 1)\n\n- Walk');
  });
});
