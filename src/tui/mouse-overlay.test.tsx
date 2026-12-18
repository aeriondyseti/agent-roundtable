// 012.02: highlighting, copying and the wheel in the overlays, through the running app with a fake clipboard.
import './force-color.js'; // first: the highlight is an escape code
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import type { ActivityItem } from '../contracts/activity.js';
import type { ParticipantState } from '../contracts/domain.js';
import { App, type AppProps } from './app.js';
import { FakeRoomSource } from './fake-source.js';

afterEach(() => cleanup());
const ESC = '\u001B';
const WHEEL = { up: 64, down: 65 };
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string | undefined) => (s ?? '').replace(/\u001B\[[0-9;]*m/g, '');
const agent = (name: string): ParticipantState => ({ name, harness: 'codex', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, usage: null });
const item = (seq: number, over: Partial<ActivityItem> = {}): ActivityItem => ({ stream: { participant: 'astra', harness: 'codex', sessionId: 'astra', generation: 1 }, seq, at: '2026-09-28T10:00:00.000Z', kind: 'tool_call', summary: `step ${seq}.`, detailTruncated: false, ...over });

async function setup(command: string, opts: { agents?: string[]; prepare?: (src: FakeRoomSource) => void; props?: Partial<AppProps> } = {}) {
  const src = new FakeRoomSource({ participants: (opts.agents ?? ['astra', 'claude']).map(agent) });
  opts.prepare?.(src);
  const copied: string[] = [];
  const ui = render(<App source={src} humanName="Kevin" width={100} height={24} copyText={(t) => copied.push(t)} {...opts.props} />);
  await tick(100);
  const type = async (s: string) => {
    ui.stdin.write(s);
    await tick();
  };
  await type(command);
  await type('\r');
  await tick();
  const rows = () => plain(ui.lastFrame()).split('\n');
  /** The 1-based cell where `text` starts. */
  const cell = (text: string): [col: number, row: number] => {
    const row = rows().findIndex((r) => r.includes(text));
    assert.ok(row >= 0, `"${text}" is on screen:\n${rows().join('\n')}`);
    return [rows()[row]!.indexOf(text) + 1, row + 1];
  };
  const send = async (...reports: Array<[code: number, at: [number, number], final?: 'M' | 'm']>) => {
    ui.stdin.write(reports.map(([code, [c, r], final]) => `${ESC}[<${code};${c};${r}${final ?? 'M'}`).join(''));
    await tick();
  };
  /** Drags over `text`, which is on one row, and lets go. */
  const drag = async (text: string) => {
    const [c, r] = cell(text);
    await send([0, [c, r]], [32, [c + text.length - 1, r]], [0, [c + text.length - 1, r], 'm']);
  };
  const highlighted = () => [...(ui.lastFrame() ?? '').matchAll(/\u001B\[7m(.*?)\u001B\[27m/g)].map((m) => plain(m[1])).filter((s) => s.trim() !== '' && s !== ' agent-roundtable ');
  const status = () => rows().at(-1)!;
  return { src, ui, copied, rows, cell, send, drag, highlighted, status, type };
}

const overlays: Array<[command: string, text: string]> = [
  ['/help', 'send (to everyone'],
  ['/who', 'Participants (2)'],
  ['/settings', 'Batch held messages'],
  ['/detail #1', 'what it says'],
  ['/activity @astra', 'step 2.'],
];
const prepare = (src: FakeRoomSource) => {
  src.post('claude', ['astra'], 'here is what it says today');
  src.setActivity('astra', [item(1), item(2)]);
};

for (const layout of ['top', 'left'] as const) {
  test(`in every overlay a drag copies what it highlights, and closing clears the highlight (${layout})`, async () => {
    for (const [command, text] of overlays) {
      const t = await setup(command, { prepare, props: { layout, panelWidth: 30, panelBreakpoint: 90 } });
      await t.drag(text);
      assert.deepEqual(t.copied, [text], command);
      assert.deepEqual(t.highlighted(), [text], command);
      assert.match(t.status(), new RegExp(`Sent ${text.length} characters`), command);
      await t.type(ESC);
      assert.ok(t.rows().some((r) => r.includes('here is what it says')), `${command} closed`);
      assert.deepEqual(t.highlighted(), [], command);
      assert.doesNotMatch(t.status(), /clipboard/, command);
      cleanup();
    }
  });
}

test('opening an overlay clears the highlight of the conversation', async () => {
  const t = await setup('', { prepare });
  await t.drag('what it says');
  assert.deepEqual(t.highlighted(), ['what it says']);
  await t.type('?');
  assert.match(t.rows().join('\n'), /Delivery marks|more line/);
  assert.deepEqual(t.highlighted(), []);
  await t.type(ESC);
  assert.deepEqual(t.highlighted(), []);
});

test('saving /settings, which closes it later than the key, clears a highlight made meanwhile', async () => {
  const t = await setup('/settings', { prepare });
  const request = t.src.request.bind(t.src);
  let save = () => {};
  t.src.request = ((method: string, params: never) => (method === 'settings_update' ? new Promise<void>((r) => (save = r)).then(() => request(method as never, params)) : request(method as never, params))) as typeof t.src.request;
  await t.type(`${ESC}[C`);
  await t.type('\r');
  await t.drag('Batch held messages');
  assert.deepEqual(t.highlighted(), ['Batch held messages']);
  save();
  await tick();
  assert.match(t.rows().join('\n'), /Settings saved/);
  assert.deepEqual(t.highlighted(), []);
  assert.doesNotMatch(t.status(), /clipboard/);
});

test('/who and /activity are held during a drag, say so, and copy what was under the mouse', async () => {
  const t = await setup('/activity @astra', { prepare });
  const [c, r] = t.cell('step 1.');
  await t.send([0, [c, r]], [32, [c + 6, r]]);
  t.src.appendActivity('astra', Array.from({ length: 40 }, (_, i) => item(i + 3)));
  await tick();
  assert.deepEqual(t.highlighted(), ['step 1.']);
  assert.match(t.status(), /view held/);
  assert.doesNotMatch(t.status(), /live/);
  await t.send([0, [c + 6, r], 'm']);
  assert.deepEqual(t.copied, ['step 1.']);
  assert.ok(t.rows().some((row) => row.includes('step 42.')), 'after the release the pane follows again');
  cleanup();

  const w = await setup('/who');
  const at = w.cell('claude        '); // in the pane, not in the top bar
  await w.send([0, at]);
  w.src.setParticipant(agent('bravo'));
  w.src.setParticipant({ ...agent('claude'), activity: 'busy' });
  await tick();
  assert.match(w.rows().join('\n'), /Participants \(2\)/);
  await w.send([32, [at[0] + 5, at[1]]], [0, [at[0] + 5, at[1]], 'm']);
  assert.deepEqual(w.copied, ['claude']);
  assert.match(w.rows().join('\n'), /Participants \(3\)/);
  assert.deepEqual(w.highlighted(), ['claude'], 'the highlight stays on its agent');
});

test('a wrapped text copies as one line in /detail and /activity, without the indent or the marker', async () => {
  const long = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
  const short = long.slice(0, long.indexOf(' word22')); // /detail shows three rows of the message
  const t = await setup('/detail #1', { prepare: (src) => void src.post('claude', ['astra'], `${short}\nlast line`) });
  const from = t.cell('word0 ');
  const to = t.cell('last line');
  assert.equal(to[1] - from[1], 2, 'it wraps');
  await t.send([0, from], [32, [to[0] + 8, to[1]]], [0, [to[0] + 8, to[1]], 'm']);
  assert.deepEqual(t.copied, [`${short}\nlast line`]);
  cleanup();

  const a = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', [item(1, { detail: `${long}\n  indented` })]) });
  await a.type('\r');
  const start = a.cell('word0 ');
  const end = a.cell('indented');
  assert.ok(end[1] - start[1] >= 2, 'it wraps');
  await a.send([0, start], [32, [end[0] + 7, end[1]]], [0, [end[0] + 7, end[1]], 'm']);
  assert.deepEqual(a.copied, [`${long}\n  indented`]);
});

test('the marker and the hint under an overlay are never copied', async () => {
  for (const [command, hint] of [['/help', /more line/], ['/activity @astra', /Esc back/]] as const) {
    const t = await setup(command, { prepare, props: { height: 16 } });
    const row = t.rows().findIndex((r) => hint.test(r));
    assert.ok(row > 0, command);
    await t.send([0, [2, row]], [32, [60, row + 1]], [0, [60, row + 1], 'm']);
    assert.equal(t.copied.length, 1, command);
    assert.doesNotMatch(t.copied[0]!, hint, command);
    cleanup();
  }
});

test('the wheel scrolls every overlay that does not fit, both ways, and clears the highlight', async () => {
  const many = Array.from({ length: 20 }, (_, i) => `agent${String(i).padStart(2, '0')}`);
  const cases: Array<[command: string, height: number, top: string, bottom: string]> = [
    ['/help', 20, 'Keys', 'Monochrome: set'],
    ['/who', 20, 'Participants (21)', 'Esc to close'],
    ['/settings', 12, 'ROOM SETTINGS', '↑↓ choose'],
    ['/detail #1', 12, 'Message #1', 'no attempts yet'],
  ];
  for (const [command, height, top, bottom] of cases) {
    const t = await setup(command, { agents: [...many, 'astra'], prepare, props: { height } });
    const at = t.cell(top);
    const shows = (text: string) => t.rows().some((r) => r.includes(text));
    assert.ok(!shows(bottom) && shows('more line'), `${command} doesn't fit:\n${t.rows().join('\n')}`);
    await t.drag(top);
    assert.deepEqual(t.highlighted(), [top], command);
    await t.send(...Array.from({ length: 20 }, (): [number, [number, number]] => [WHEEL.down, at]));
    assert.ok(shows(bottom) && !shows(top), `${command} scrolled to its end:\n${t.rows().join('\n')}`);
    assert.deepEqual(t.highlighted(), [], command);
    await t.send([WHEEL.up, at]);
    assert.ok(!shows(bottom), `${command} one step up, with no steps left over from the end`);
    await t.send(...Array.from({ length: 20 }, (): [number, [number, number]] => [WHEEL.up, at]));
    assert.ok(shows(top), command);
    cleanup();
  }
});

test('the wheel in /activity scrolls by line, stays put when items arrive, and follows again at the end', async () => {
  const t = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', Array.from({ length: 60 }, (_, i) => item(i + 1))) });
  const shows = (text: string) => t.rows().some((r) => r.includes(text));
  const at: [number, number] = [10, 10];
  assert.ok(shows('step 60.'));
  await t.send([WHEEL.up, at], [WHEEL.up, at]);
  assert.ok(shows('step 54.') && !shows('step 55.'), t.rows().join('\n'));
  t.src.appendActivity('astra', [item(61)]);
  await tick();
  assert.ok(shows('step 54.') && !shows('step 55.'));
  assert.ok(shows('↓ 7 more lines'), t.rows().join('\n'));
  assert.doesNotMatch(t.status(), /live/);
  await t.send(...Array.from({ length: 5 }, (): [number, [number, number]] => [WHEEL.down, at]));
  assert.ok(shows('step 61.') && !shows('more line'));
  t.src.appendActivity('astra', [item(62)]);
  await tick();
  assert.ok(shows('step 62.'));
  await t.send(...Array.from({ length: 40 }, (): [number, [number, number]] => [WHEEL.up, at]));
  assert.ok(shows('step 1.'));
  await t.type(`${ESC}[A`);
  assert.ok(shows('▶') && shows('step 61.'), 'a key goes back to the selected item');
});

test('review fix: /activity scrolled to its oldest lines stays there when the oldest are dropped', async () => {
  const t = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', Array.from({ length: 200 }, (_, i) => item(i + 1))) });
  t.src.appendActivity('astra', Array.from({ length: 800 }, (_, i) => item(i + 201)));
  await tick();
  await t.send(...Array.from({ length: 400 }, (): [number, [number, number]] => [WHEEL.up, [10, 10]]));
  const shows = (text: string) => t.rows().some((r) => r.includes(text));
  assert.ok(shows('step 1.'));
  t.src.appendActivity('astra', [item(1001), item(1002)]);
  await tick();
  assert.ok(shows('step 3.') && !shows('step 1002.'), t.rows().join('\n'));
});

test('review fix: /activity scrolled into a wrapped detail stays in it when the window gets wider', async () => {
  const detail = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const src = new FakeRoomSource({ participants: [agent('astra')] });
  src.setActivity('astra', Array.from({ length: 40 }, (_, i) => item(i + 1, i === 34 ? { detail } : {})));
  const app = (width: number) => <App source={src} humanName="Kevin" width={width} height={24} copyText={() => {}} />;
  const ui = render(app(60));
  await tick(100);
  for (const keys of ['/activity @astra', '\r', ...Array.from({ length: 5 }, () => `${ESC}[A`), '\r']) {
    ui.stdin.write(keys);
    await tick();
  }
  ui.stdin.write(`${ESC}[<65;10;10M`.repeat(10));
  await tick();
  assert.match(plain(ui.lastFrame()), /word2\d\d/);
  ui.rerender(app(120));
  await tick();
  assert.match(plain(ui.lastFrame()), /word\d+/);
  assert.doesNotMatch(plain(ui.lastFrame()), /step 1\./);
});

test('review fix: a window too short for all of /activity still shows an item, and marks a cut head', async () => {
  const reason = 'a reason that needs two rows of a window this narrow, because it goes on for quite a while longer than one';
  for (const [height, cut] of [[14, false], [12, true]] as const) {
    const t = await setup('/activity @astra', {
      agents: ['astra', ...Array.from({ length: 6 }, (_, i) => `another-agent-${i}`)],
      prepare: (src) => void src.setActivity('astra', Array.from({ length: 10 }, (_, i) => item(i + 1)), { coverage: 'partial', reason, olderEvicted: true }),
      props: { width: 80, height },
    });
    const all = t.rows().join('\n');
    assert.match(all, /step 10\./, all);
    assert.match(all, /Activity · astra/);
    if (cut) assert.match(all, /…\s*\n.*step 10\./, all);
    cleanup();
  }
});

test('review fix: rows still on screen keep their highlight when the first one scrolls out', async () => {
  const t = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', Array.from({ length: 60 }, (_, i) => item(i + 1))) });
  const steps = () => t.rows().flatMap((r) => /step \d+\./.exec(r)?.[0] ?? []);
  const [first, second, third] = steps();
  const from = t.cell(first!), to = t.cell(third!);
  await t.send([0, from], [32, [to[0] + third!.length - 1, to[1]]], [0, [to[0] + third!.length - 1, to[1]], 'm']);
  assert.match(t.copied[0]!, new RegExp(`^${first}\\n.*${second}\\n.*${third}$`));
  t.src.appendActivity('astra', [item(61)]);
  await tick();
  assert.ok(!steps().includes(first!));
  const marked = t.highlighted().join('\n');
  assert.ok(marked.includes(second!) && marked.includes(third!), marked);
  assert.ok(!marked.includes(steps()[2]!), marked);
});

test('review fix: an overlay that outgrows the window during a drag keeps its last row, not a marker', async () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `agent${i}`);
  const probe = await setup('/who', { agents: names(14) });
  const rules = probe.rows().flatMap((r, i) => (/^─+$/.test(r) ? [i] : []));
  cleanup();
  const t = await setup('/who', { agents: names(rules[1]! - rules[0]! - 1 - 3) }); // with the title and the two closing rows, it fits exactly
  assert.doesNotMatch(t.rows().join('\n'), /more line/);
  const from = t.cell('Participants (');
  const to = t.cell('Esc to close');
  await t.send([0, from]);
  for (let i = 0; i < 10; i++) t.src.setParticipant(agent(`late${i}`));
  await tick();
  assert.doesNotMatch(t.rows().join('\n'), /more line/);
  await t.send([32, [to[0] + 11, to[1]]], [0, [to[0] + 11, to[1]], 'm']);
  assert.match(t.copied[0]!, /Esc to close$/);
  assert.match(t.rows().join('\n'), /more line/);
});

test('the wheel reaches the end of a long expanded detail', async () => {
  const detail = Array.from({ length: 50 }, (_, i) => `row ${i}.`).join('\n');
  const t = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', [item(1, { detail })]) });
  await t.type('\r');
  const shows = (text: string) => t.rows().some((r) => r.includes(text));
  assert.ok(shows('row 0.') && !shows('row 49.'));
  await t.send(...Array.from({ length: 30 }, (): [number, [number, number]] => [WHEEL.down, [10, 10]]));
  assert.ok(shows('row 49.'));
});

test('a row that is drawn empty still takes its row, so the rows under it are where the mouse is', async () => {
  const reason = `${'x'.repeat(80 + 98)}\u3000\nsecond line`; // fills two rows, so the wide space wraps to a row of its own
  const t = await setup('/activity @astra', { prepare: (src) => void src.setActivity('astra', [item(1)], { coverage: 'partial', reason }) });
  assert.equal(t.cell('second line')[1] - t.cell('Partial coverage')[1], 3, t.rows().join('\n'));
  await t.drag('second line');
  await t.drag('step 1.');
  assert.deepEqual(t.copied, ['second line', 'step 1.']);
});

test('a short window keeps the chosen setting in view', async () => {
  const s = await setup('/settings', { props: { height: 12 } });
  for (let i = 0; i < 3; i++) await s.type(`${ESC}[B`);
  assert.ok(s.rows().some((r) => r.includes('› Compaction warning')), s.rows().join('\n'));
});

test('/who pages with the keys when it does not fit', async () => {
  const t = await setup('/who', { agents: Array.from({ length: 30 }, (_, i) => `a${i}`) });
  assert.match(t.rows().join('\n'), /↓ \d+ more lines · PgDn/);
  for (let i = 0; i < 4; i++) await t.type(`${ESC}[6~`);
  assert.match(t.rows().join('\n'), /a29 /);
  assert.match(t.rows().join('\n'), /Esc to close/);
});
