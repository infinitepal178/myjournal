import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS test helper
import { createFakeGitHub } from '../../tests/fake-github.mjs';
import { parseJots, serializeJots, classifyPath, jotsPath } from './entries';
import {
  applyAnswer,
  dueFollowUps,
  effectiveDue,
  habitStats,
  isScheduled,
  logDay,
  newFollowUp,
  newHabit,
  parseFollowUps,
  renderFollowUpsMd,
  serializeFollowUps,
  unresolvedFollowUps,
  type FollowUpFile,
} from './followups';
import { GitHub } from './github';
import { Journal } from './journal';
import { searchIndex } from './journalIndex';

const T = '2026-11-27'; // a Friday

describe('repeating commitments', () => {
  it('schedules every N days from the start', () => {
    const h = newHabit('Walk 20 min', '2026-11-24', 2, []);
    expect(isScheduled(h, '2026-11-24')).toBe(true);
    expect(isScheduled(h, '2026-11-25')).toBe(false);
    expect(isScheduled(h, '2026-11-26')).toBe(true);
    expect(isScheduled(h, '2026-11-23')).toBe(false);
    // Missed days don't pile up: next ask is the first scheduled day from today on.
    expect(effectiveDue(h, T)).toBe('2026-11-28');
    expect(habitStats(h, T)).toMatchObject({ scheduled: 2, missed: 2, full: 0 });
  });
  it('logging today moves the next ask forward, and can be undone', () => {
    let h = newHabit('Bed by 11', '2026-11-20', 1, []);
    expect(effectiveDue(h, T)).toBe(T);
    h = logDay(h, T, { a: 'partial' }, T);
    expect(h.due).toBe('2026-11-28');
    expect(dueFollowUps({ version: 1, items: [h] }, T)).toEqual([]);
    h = logDay(h, T, null, T);
    expect(effectiveDue(h, T)).toBe(T);
  });
  it('turns a one-time commitment into a repeating one with "keep reminding me"', () => {
    const f = newFollowUp('Call Mum', '2026-11-20', '2026-11-25', ['Mum'], undefined, 'x');
    const kept = applyAnswer(f, { choice: 'partial', outcome: 'Short call', keep: 7 }, T);
    expect(kept.status).toBe('open');
    expect(kept.repeat).toEqual({ every: 7, start: T });
    expect(kept.log).toEqual({ [T]: { a: 'partial', note: 'Short call' } });
    expect(kept.due).toBe('2026-12-04');
    const resolved = applyAnswer(f, { choice: 'none', outcome: '' }, T);
    expect(resolved).toMatchObject({ status: 'not-done', closed: T });
    const habit = applyAnswer(kept, { choice: 'habit-formed', outcome: '' }, T);
    expect(habit.status).toBe('habit');
  });
  it('lists unresolved one-time commitments and writes a readable file', () => {
    const file: FollowUpFile = {
      version: 1,
      items: [
        newFollowUp('Reply to Sam', '2026-11-20', '2026-11-25', [], undefined, 'late'),
        newFollowUp('Plan trip', '2026-11-20', '2026-11-30', [], undefined, 'soon'),
        logDay(newHabit('Walk', '2026-11-25', 1, []), '2026-11-26', { a: 'full' }, T),
      ],
    };
    expect(unresolvedFollowUps(file, T).map((f) => f.id)).toEqual(['late']);
    const back = parseFollowUps(serializeFollowUps(file));
    expect(back.items.find((i) => i.repeat)?.repeat).toEqual({ every: 1, start: '2026-11-25' });
    const md = renderFollowUpsMd(back, T);
    expect(md).toContain('## Repeating');
    expect(md).toContain('- Walk: every day since Wed 25 Nov 2026 · 1 full, 0 partial, 0 none · ●');
    expect(md).toContain('Reply to Sam: ask on Wed 25 Nov 2026 · from Fri 20 Nov 2026 · **unresolved**');
  });
});

describe('jots', () => {
  it('round-trips, keeping lines that look like headings', () => {
    const jots = [
      { time: '08:05', text: 'Coffee thoughts.\n\n## not a heading' },
      { time: '22:41', text: 'The meeting ran over again.' },
    ];
    const md = serializeJots('2026-11-27', jots);
    expect(md).toContain('# Jots · Fri 27 Nov 2026');
    expect(parseJots(md)).toEqual(jots);
    expect(classifyPath(jotsPath('2026-11-27'))).toEqual({ kind: 'jots', date: '2026-11-27' });
  });
  it('appends jots from two devices without losing either, and makes them searchable', async () => {
    const fake = createFakeGitHub();
    const gh = new GitHub('me', 'myjournal-data', 'tok', fake.fetch);
    const info = await gh.getRepo();
    const j = new Journal(gh, info.defaultBranch, info.htmlUrl);
    await j.bootstrap(info);
    await j.saveJot(T, 'First thought', '09:00');
    fake.write(jotsPath(T), serializeJots(T, [...parseJots(fake.file(jotsPath(T))), { time: '09:30', text: 'From my laptop' }]));
    const r = await j.saveJot(T, 'Rant about traffic', '10:15');
    expect(r.jots.map((x) => x.text)).toEqual(['First thought', 'From my laptop', 'Rant about traffic']);
    expect(searchIndex(r.index, 'traffic')).toEqual([{ date: T, match: 'Rant about traffic' }]);
    const o = await j.overview();
    expect(o.jotDays.has(T) && o.written.has(T)).toBe(true);
    expect((await j.loadDay(T)).jots).toHaveLength(3);
  });
});
