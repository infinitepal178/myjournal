// End-to-end check: builds nothing, serves dist/ with `vite preview`, and drives
// the app in Chromium at phone size against an in-memory fake GitHub.
// Usage: npm run build && npm run e2e   (SHOTS=dir to save screenshots)

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGitHub } from '../fake-github.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const PORT = 4179;
const URL = `http://localhost:${PORT}/`;
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes(String(PORT)) && resolve());
  server.on('exit', (c) => reject(new Error(`preview exited ${c}`)));
  setTimeout(() => reject(new Error('preview did not start')), 20000);
});

const fake = createFakeGitHub();
const browser = await chromium.launch();
const errors = [];
let failures = 0;

function check(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    failures++;
    console.log(`  ✕ ${msg}`);
  }
}

async function newPage(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // A 404 is how GitHub says "no entry for this day yet", so the browser logs those; they're expected.
  page.on('console', (m) => m.type() === 'error' && !/status of 404/.test(m.text()) && errors.push(m.text()));
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const r = fake.handle(req.method(), req.url(), req.postData(), await req.allHeaders());
    await route.fulfill({ status: r.status, body: r.body, contentType: r.contentType, headers: cors });
  });
  return { ctx, page };
}

async function shot(page, name) {
  // Compare with the real screen width too: on a phone the browser zooms out to fit a page that is too wide.
  const over = await page.evaluate(() => document.documentElement.scrollWidth - Math.min(window.innerWidth, window.screen.width));
  check(over <= 0, `${name}: no sideways scrolling`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

const today = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();
const dir = `daily/${today.slice(0, 4)}/${today.slice(5, 7)}/${today}`;

try {
  const { ctx, page } = await newPage({ ...devices['Pixel 7'] });

  console.log('Connect');
  await page.goto(URL);
  await shot(page, '01-connect');
  await page.fill('#repo', 'https://github.com/me/myjournal-data');
  await page.fill('#token', 'github_pat_test');
  await page.click('button:has-text("Connect")');
  await page.waitForSelector('text=Full check-in');
  check(fake.file('.journal/config.json') !== null, 'created .journal/config.json');
  check(fake.file('.journal/index.json') !== null, 'created .journal/index.json');
  await shot(page, '02-today-home');

  console.log('Full check-in');
  await page.click('button:has-text("Start")');
  check(await page.waitForSelector('nav.tabbar', { state: 'hidden', timeout: 2000 }).then(() => true, () => false), 'tab bar hidden while answering');
  await page.click('button.mood:has-text("good")');
  await page.click('[aria-label="Energy"] button:has-text("3")');
  await shot(page, '03-flow-mood');
  await page.click('button:has-text("Next")');
  await page.fill('#gratitude-g1', 'A long call with Mum. She sounded happy.');
  await shot(page, '04-flow-gratitude');
  await page.click('button:has-text("Next")');
  await page.fill('#gratitude-g2', 'Slept 8 hours.');
  await page.click('button:has-text("Next")');
  const before = await page.textContent('h1.q');
  await page.click('button:has-text("Another prompt")');
  const after = await page.textContent('h1.q');
  check(before !== after && after.length > 5, `↻ swaps the prompt ("${before}" → "${after}")`);
  await page.fill('#gratitude-g3', 'Sam, without being asked.');
  await page.click('button:has-text("Next")');
  await page.click('[aria-label="Me"] button:has-text("4")');
  await page.fill('#notes-me', 'Gym in the morning.');
  await page.click('button:has-text("Next")');
  await page.fill('#add-person', 'Mum');
  await page.click('button:has-text("Add")');
  await page.click('[aria-label="Relationships"] button:has-text("3")');
  await shot(page, '05-flow-people');
  await page.click('button:has-text("Next")');
  await page.click('button:has-text("Skip")'); // work
  check(await page.isVisible('text=What would make the next 30 days good?'), 'asks about the next 30 days');
  await page.fill('#notes-next30', 'Run three times a week.');
  check((await page.getAttribute('[aria-label="Check in with me"] button:has-text("In a week")', 'aria-pressed')) === 'true', 'check-in defaults to in a week');
  await page.click('[aria-label="Check in with me"] button:has-text("End of next month")');
  check(await page.evaluate(() => document.querySelector('#notes-next30')?.tagName === 'TEXTAREA'), '30-day answer box is multi-line');
  await page.click('.flow-foot button:has-text("Next")');
  await page.waitForSelector('text=Looks good?');
  await shot(page, '06-flow-review');
  await page.click('button:has-text("Save to GitHub")');
  await page.waitForSelector('text=day streak');
  check(await page.isVisible("text=I'll ask you about"), 'done screen lists the new follow-up');
  await shot(page, '07-done');
  const fu0 = JSON.parse(fake.file('.journal/followups.json') ?? '{"items":[]}').items;
  const endNextMonth = (() => {
    const [y, m] = today.split('-').map(Number);
    const d = new Date(Date.UTC(y, m + 1, 0));
    return d.toISOString().slice(0, 10);
  })();
  check(fu0.length === 1 && fu0[0].id === `${today}-next30` && fu0[0].due === endNextMonth && fu0[0].text === 'Run three times a week.', `30-day answer saved as a follow-up for ${endNextMonth}`);
  check((fake.file('followups.md') ?? '').includes('- [ ] Run three times a week.'), 'followups.md written');
  const g = fake.file(`${dir}/gratitude.md`) ?? '';
  const l = fake.file(`${dir}/life.md`) ?? '';
  check(g.includes('1. A long call with Mum. She sounded happy.') && g.includes('3. Sam, without being asked.'), 'gratitude.md written');
  check(/mood: 4/.test(l) && /people: \[Mum\]/.test(l) && l.includes('## Next 30 days\nRun three times a week.'), 'life.md written');
  check(/^gratitude \+ life \+ follow-ups: /.test(fake.commitMessages()[0]), `saved as one commit ("${fake.commitMessages()[0]}")`);
  check(JSON.parse(fake.file('.journal/index.json')).days[today]?.mood === 4, 'index.json updated');

  console.log('History');
  await page.click('nav a:has-text("History")');
  await page.waitForSelector('.entry >> text=A long call with Mum');
  check(await page.isVisible(`.cal button[aria-pressed="true"] .dot-g`), 'calendar shows a gratitude dot today');
  await shot(page, '08-history');
  await page.click('.entry button:has-text("Life")');
  check(await page.isVisible('.entry >> text=Gym in the morning.'), 'life tab shows notes');
  await page.fill('#search', 'slept');
  check(await page.isVisible('.results >> text=Slept 8 hours.'), 'search finds gratitude');
  await page.fill('#search', '');

  console.log('Weekly check-in');
  await page.click('nav a:has-text("Check-in")');
  await page.waitForSelector('#weekly-0');
  check(await page.isVisible('text=A long call with Mum. She sounded happy.'), 'week summary lists gratitude');
  await page.fill('#weekly-0', 'The call with Mum.');
  await page.fill('#weekly-2', 'Plan a weekend trip with Priya');
  check(await page.isChecked('#weekly-remind-2'), 'relationship plan gets a follow-up by default');
  const q1 = await page.textContent('label[for="weekly-5"]');
  await page.click('button:has-text("↻ Another")');
  const q2 = await page.textContent('label[for="weekly-5"]');
  check(q1 !== q2, `↻ swaps the weekly question ("${q1}" → "${q2}")`);
  await page.fill('#weekly-5', 'Avoided the budget talk.');
  await shot(page, '09-checkin');
  await page.click('button:has-text("Save check-in")');
  await page.waitForSelector('.toast');
  const weekFu = JSON.parse(fake.file('.journal/followups.json')).items.find((f) => f.id.endsWith('a-relationship-to-invest-in-next-week'));
  check(!!weekFu && weekFu.text === 'Plan a weekend trip with Priya' && weekFu.due > today, `weekly plan saved as a follow-up (due ${weekFu?.due})`);
  const weeklyFile = fake.paths().find((p) => p.startsWith('checkins/weekly/'));
  check(!!weeklyFile && fake.file(weeklyFile).includes('## Best moment of the week\nThe call with Mum.'), 'weekly check-in written');
  check(fake.file(weeklyFile).includes(`question: ${q2}`) || fake.file(weeklyFile).includes(`question: "${q2}"`) || fake.file(weeklyFile).includes(`question: '${q2}'`), 'weekly question stored in the file');

  console.log('Reload keeps you connected');
  await page.goto(URL + '#today');
  await page.waitForSelector('text=Saved for today');
  check(true, 'today shows the saved entry after reload');

  console.log('Draft survives closing the app');
  await page.click('button:has-text("Edit gratitude")');
  await page.fill('#gratitude-g1', 'Changed my mind about this one.');
  await page.click('[aria-label="Close and keep draft"]');
  await page.reload();
  await page.waitForSelector('text=Continue where you left off');
  check(true, 'draft offered after reload');

  console.log('Edited elsewhere');
  fake.write(`${dir}/gratitude.md`, '1. Edited on github.com\n');
  await page.click('button:has-text("Continue")');
  for (let i = 0; i < 3; i++) await page.click('button:has-text("Next")');
  await page.click('button:has-text("Save to GitHub")');
  await page.waitForSelector('text=changed on GitHub or another device');
  check(fake.file(`${dir}/gratitude.md`) === '1. Edited on github.com\n', 'did not overwrite the other edit');
  await shot(page, '10-conflict');
  await page.click('button:has-text("Save mine anyway")');
  await page.waitForSelector('text=day streak');
  check(fake.file(`${dir}/gratitude.md`).includes('1. Changed my mind about this one.'), 'saved after choosing to overwrite');

  console.log('A follow-up comes due');
  const yesterday = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();
  const items = JSON.parse(fake.file('.journal/followups.json')).items;
  items.push({ id: 'due-1', text: 'Call Priya about the trip', people: ['Priya'], created: yesterday, due: today, status: 'open' });
  fake.write('.journal/followups.json', JSON.stringify({ version: 1, items }));
  await page.goto(URL + '#today');
  await page.reload(); // a fresh open, like coming back the next day
  await page.waitForSelector('text=A follow-up is due');
  check(await page.isVisible('nav .badge'), 'Commitments tab shows a dot');
  await page.click('.followup:has-text("Call Priya about the trip") button.chip:has-text("Full")');
  await page.fill('textarea[aria-label^="What happened"]', 'Called her, trip is on for December.');
  await shot(page, '16-followup-due');
  await page.click('button:has-text("Save follow-ups")');
  await page.waitForSelector('text=Follow-ups saved');
  const done1 = JSON.parse(fake.file('.journal/followups.json')).items.find((f) => f.id === 'due-1');
  check(done1?.status === 'done' && done1.outcome === 'Called her, trip is on for December.', 'answer saved with what happened');
  check(!(await page.isVisible('nav .badge')), 'dot clears once answered');

  console.log('Follow-up as the first step of the check-in');
  const items2 = JSON.parse(fake.file('.journal/followups.json')).items;
  items2.push({ id: 'due-2', text: 'Go to bed by 11', people: [], created: yesterday, due: today, status: 'open' });
  fake.write('.journal/followups.json', JSON.stringify({ version: 1, items: items2 }));
  await page.goto(URL + '#today');
  await page.reload(); // a fresh open, like coming back the next day
  await page.waitForSelector('text=A follow-up is due');
  await page.click('button:has-text("Edit check-in")');
  await page.waitForSelector('text=How did it go?');
  await page.click('button.chip:has-text("Not yet")');
  await page.click('button.chip:has-text("Ask end of next week")');
  for (let i = 0; i < 20 && !(await page.isVisible('text=Looks good?')); i++) await page.click('.flow-foot button:has-text("Next")');
  check(await page.isVisible('text=1 follow-up answered'), 'review mentions the follow-up');
  await page.click('button:has-text("Save to GitHub")');
  await page.waitForSelector('text=day streak');
  const snoozed = JSON.parse(fake.file('.journal/followups.json')).items.find((f) => f.id === 'due-2');
  check(snoozed?.status === 'open' && snoozed.due > today && snoozed.snoozed === 1, `"Not yet" moves it later (now ${snoozed?.due})`);

  console.log('Commitments tab (habit board)');
  const fuFile = () => JSON.parse(fake.file('.journal/followups.json')).items;
  await page.click('nav a:has-text("Commitments")');
  await page.waitForSelector("text=What I said I'd do");
  check(await page.isVisible('.commit >> text=Plan a weekend trip with Priya'), 'lists one-time commitments in the next 15 days');
  await page.click('summary:has-text("Closed")');
  check(await page.isVisible('text=Called her, trip is on for December.'), 'closed list shows what happened');
  // A one-time commitment becomes a daily one with "Keep reminding me".
  await page.click('.commit-head:has-text("Go to bed by 11")');
  await page.click('.commit button.chip:has-text("Partial")');
  await page.click('button.chip:has-text("Keep reminding me")');
  await page.click('button.chip:has-text("Every day")');
  await page.click('button:has-text("Save 1 change")');
  await page.waitForSelector('text=Saved 1 change');
  const bed = fuFile().find((f) => f.id === 'due-2');
  check(bed?.repeat?.every === 1 && bed.log?.[today]?.a === 'partial' && bed.status === 'open', '"Keep reminding me" turns it into a daily commitment');
  check(await page.isVisible('.habit >> text=Go to bed by 11'), 'it moves to the habit board');
  // None → stays open and asks again at the chosen time.
  await page.click('.commit-head:has-text("Plan a weekend trip with Priya")');
  await page.click('.commit button.chip:has-text("None")');
  check((await page.getAttribute('[aria-label="Then"] button:has-text("Check again")', 'aria-pressed')) === 'true', 'None defaults to "Check again"');
  await page.click('[aria-label="Check again when?"] button:has-text("End of next month")');
  await page.fill('textarea[aria-label^="What happened"]', 'Busy weekend, moving it.');
  await shot(page, '17a-check-again');
  await page.click('button:has-text("Save 1 change")');
  const tripSaved = () => fuFile().find((f) => f.text === 'Plan a weekend trip with Priya');
  for (let i = 0; i < 50 && !tripSaved()?.log; i++) await page.waitForTimeout(100);
  const trip = tripSaved();
  check(trip?.status === 'open' && trip.due === endNextMonth && trip.log?.[today]?.a === 'none', `"Check again" keeps it open until ${trip?.due} with today's answer kept`);
  await page.click('summary:has-text("Later")'); // more than 15 days away, so it's folded under Later
  await page.click('.commit-head:has-text("Plan a weekend trip with Priya")');
  check(await page.isVisible('.commit >> text=So far: None'), 'shows earlier answers');
  await page.click('.commit-head:has-text("Plan a weekend trip with Priya")');
  // Tap today's square: partial → none.
  await page.click('.habit:has-text("Go to bed by 11") .cell.is-today');
  check(await page.isVisible('.habit:has-text("Go to bed by 11") .cell.is-today.c-none'), 'tapping a square cycles Full → Partial → None');
  // Add a repeating commitment.
  await page.click('button:has-text("+ New commitment")');
  await page.fill('#commit-text', 'Walk 20 minutes');
  await page.click('[aria-label="Kind"] button:has-text("Repeating")');
  await page.click('[aria-label="How often?"] button:has-text("Every day")');
  await page.click('.card button:has-text("Add")');
  await page.click('.habit:has-text("Walk 20 minutes") .cell.is-today');
  await shot(page, '17-commitments');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/17-commitments-viewport.png` });
  const fab = await page.locator('.fab').boundingBox();
  const saveBtn = await page.locator('.save-bar .btn.primary').boundingBox();
  const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  check(fab && saveBtn && !overlaps(fab, saveBtn), '+ Jot does not cover the Save button');
  await page.click('button:has-text("Save 2 changes")');
  await page.waitForSelector('text=Saved 2 changes');
  const walk = fuFile().find((f) => f.text === 'Walk 20 minutes');
  check(walk?.repeat?.every === 1 && walk.log?.[today]?.a === 'full', 'new daily commitment saved with today marked Full');
  check(fuFile().find((f) => f.id === 'due-2')?.log?.[today]?.a === 'none', 'grid change saved');
  check((fake.file('followups.md') ?? '').includes('## Repeating\n\n- Go to bed by 11'), 'followups.md lists repeating commitments');
  // Mark one as a habit.
  await page.click('.habit-name:has-text("Walk 20 minutes")');
  await page.click("button:has-text(\"It's a habit now\")");
  await page.click('button:has-text("Save 1 change")');
  await page.waitForSelector('text=Saved 1 change');
  check(fuFile().find((f) => f.text === 'Walk 20 minutes')?.status === 'habit', '"It\'s a habit now" closes it');
  await shot(page, '18-commitments-after');

  console.log('Design review changes');
  await page.goto(URL + '#today');
  await page.waitForSelector('.week');
  check((await page.textContent('.week .written i')) === '✓', 'written days show a tick');
  const fabStyle = await page.$eval('.fab', (el) => {
    const card = document.querySelector('.card');
    return !!card && getComputedStyle(el).backgroundColor === getComputedStyle(card).backgroundColor && parseFloat(getComputedStyle(el).borderTopWidth) > 0;
  });
  check(fabStyle, '+ Jot is outlined, not a second solid button');
  await page.goto(URL + '#checkin');
  await page.waitForSelector('.save-bar');
  check(/\d+ of \d+\s*answered/.test(await page.textContent('.save-bar')), 'check-in save bar shows how many are answered');
  const ask = await page.$('.askrow');
  const askBox = ask && (await ask.boundingBox());
  check(!!askBox && askBox.height >= 44, `"Ask me" rows are at least 44px tall (${askBox?.height})`);
  await page.goto(URL + '#commitments');
  await page.waitForSelector('.habit-board');
  const todayCell = await page.locator('.habit .cell.is-today').first().boundingBox();
  check(!!todayCell && todayCell.width >= 44 && todayCell.height >= 44, `today's square is 44px (${todayCell?.width}×${todayCell?.height})`);
  await shot(page, '17c-grid-after');

  console.log('Focus habits: choose, review, recycle');
  const fuJson = () => JSON.parse(fake.file('.journal/followups.json'));
  await page.goto(URL + '#commitments');
  await page.click('button:has-text("Choose your habits")');
  await page.waitForSelector('text=Pick your focus habits');
  await page.click('.choice:has-text("Go to bed by 11")');
  for (const t of ['Read 10 pages', 'No phone at dinner']) {
    await page.fill('#habit-text', t);
    await page.click('button.btn:has-text("Add to focus")');
  }
  await page.fill('#habit-text', 'Stretch 5 minutes');
  await page.click('button.btn:has-text("Add to Up next")');
  await shot(page, '18b-habit-setup');
  check((await page.locator('.fab').count()) === 0, '+ Jot is hidden on the habit board, so it never covers Save board');
  await page.click('button:has-text("Save board")');
  await page.waitForSelector('text=Focus habits · 3 of 3');
  let board = fuJson().habits;
  const textOf = (id) => fuJson().items.find((f) => f.id === id)?.text;
  check(board?.slots === 3 && board.focus.map(textOf).join() === 'Go to bed by 11,Read 10 pages,No phone at dinner' && board.queue.map(textOf).join() === 'Stretch 5 minutes', 'board saved: 3 in focus, 1 waiting');
  check((fake.file('followups.md') ?? '').includes('## Up next\n\n1. Stretch 5 minutes'), 'followups.md lists Up next');
  check(!(await page.isVisible('.habit-name:has-text("Stretch 5 minutes")')), 'waiting habits are not on the grid');
  await shot(page, '18c-habit-widget');

  await page.click('.card button.btn.primary:has-text("now")');
  await page.waitForSelector('.flow h1.q');
  check(await page.waitForSelector('nav.tabbar', { state: 'hidden', timeout: 2000 }).then(() => true, () => false), 'tab bar hidden during the review');
  let reviewed = 0;
  for (let i = 0; i < 10 && (await page.isVisible('.flow h1.q')); i++) {
    const habitChip = page.locator(`.flow button.chip:has-text("It's a habit now")`);
    if (i === 0 && (await habitChip.count())) await habitChip.click();
    else await page.click('.flow button.chip:has-text("Full")');
    if (i === 0) await shot(page, '18d-review');
    reviewed++;
    const label = (await page.textContent('.flow-foot .btn.primary'))?.trim() ?? '';
    await page.click('.flow-foot .btn.primary');
    if (label.startsWith('Save')) break;
  }
  await page.waitForSelector('h1:has-text("Reviewed")');
  check(await page.isVisible('text=Now in focus: Stretch 5 minutes'), 'building a habit moves the next one into focus');
  board = fuJson().habits;
  check(board.focus.map(textOf).includes('Stretch 5 minutes') && board.queue.length === 0, `board after review: ${board.focus.map(textOf).join(', ')}`);
  check(/^commitments: \d+ reviewed/.test(fake.commitMessages()[0]), `one commit for ${reviewed} answers ("${fake.commitMessages()[0]}")`);
  await shot(page, '18e-review-done');
  await page.click('button:has-text("Done")');
  await page.click('a:has-text("Manage")');
  const builtCard = page.locator('.card:has(button:has-text("Work on it again"))').first();
  const builtText = (await builtCard.locator('.fu-text').textContent())?.trim();
  await builtCard.locator('button:has-text("Work on it again")').click();
  await page.click('button:has-text("Save board")');
  await page.waitForSelector('text=Focus habits · 3 of 3');
  board = fuJson().habits;
  check(board.queue.map(textOf)[0] === builtText && fuJson().items.find((f) => f.text === builtText)?.status === 'open', `a built habit can come back ("${builtText}" is first in Up next)`);

  console.log('Jot');
  await page.click('.fab');
  await page.fill('#jot-text', 'Traffic was awful, but I finished the audiobook.');
  await page.click('[aria-label="Close and keep this text"]');
  await page.click('.fab');
  check((await page.inputValue('#jot-text')) === 'Traffic was awful, but I finished the audiobook.', 'unsaved jot is kept when closed');
  await shot(page, '19-jot');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/19-jot-viewport.png` });
  await page.click('button:has-text("Save jot")');
  await page.waitForSelector('text=Jot saved');
  const jotFile = fake.paths().find((p) => p.endsWith('/jots.md'));
  check(!!jotFile && fake.file(jotFile).includes('Traffic was awful, but I finished the audiobook.'), 'jot saved to jots.md');
  await page.click('nav a:has-text("History")');
  await page.waitForSelector('.entry');
  await page.click('.cal button.today');
  await page.click('.entry button.chip:has-text("Jots")');
  check(await page.isVisible('.entry >> text=Traffic was awful'), 'History shows the jot');
  await page.fill('#search', 'audiobook');
  check(await page.isVisible('.results >> text=finished the audiobook'), 'search finds jots');
  await page.fill('#search', '');

  console.log('Settings');
  check(!(await page.isVisible('nav a:has-text("Settings")')), 'Settings is not in the tab bar');
  await page.goto(URL + '#today');
  await page.click('a.gear[aria-label="Settings"]');
  await page.click('button:has-text("Rebuild from entries")');
  await page.waitForSelector('text=Index rebuilt from 1 day of entries');
  await shot(page, '11-settings');
  await ctx.close();

  console.log('Dark mode and wide screen');
  const dark = await newPage({ ...devices['Pixel 7'], colorScheme: 'dark' });
  await dark.page.addInitScript(() =>
    localStorage.setItem('myjournal.settings', JSON.stringify({ owner: 'me', repo: 'myjournal-data', token: 't', branch: 'main' })),
  );
  await dark.page.goto(URL + '#history');
  await dark.page.waitForSelector('.entry >> text=Changed my mind');
  await shot(dark.page, '12-history-dark');
  await dark.page.goto(URL + '#today');
  await dark.page.waitForSelector('text=Saved for today');
  await shot(dark.page, '13-today-dark');
  await dark.page.goto(URL + '#commitments');
  await dark.page.waitForSelector('text=Focus habits');
  await shot(dark.page, '13b-commitments-dark');
  await dark.ctx.close();

  const wide = await newPage({ viewport: { width: 1280, height: 860 } });
  await wide.page.addInitScript(() =>
    localStorage.setItem('myjournal.settings', JSON.stringify({ owner: 'me', repo: 'myjournal-data', token: 't', branch: 'main' })),
  );
  await wide.page.goto(URL + '#history');
  await wide.page.waitForSelector('.entry >> text=Changed my mind');
  await shot(wide.page, '14-history-wide');
  await wide.page.goto(URL + '#checkin');
  await wide.page.waitForSelector('#weekly-0');
  await shot(wide.page, '15-checkin-wide');
  await wide.page.goto(URL + '#commitments/habits');
  await wide.page.waitForSelector('text=Your habit board');
  await shot(wide.page, '15b-habits-wide');
  await wide.ctx.close();
} catch (e) {
  failures++;
  console.error(e);
} finally {
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await browser.close();
  server.kill();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
