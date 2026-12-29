// 014.06: which worktree each agent is in, in the top bar, its compact fallback and the left panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { ParticipantState } from '../contracts/domain.js';
import type { GitInfo, RoomLocation, WorkspaceInfo } from '../contracts/workspace.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { lineCols, lineText } from './format.js';
import { leftPanelMinCols, sidePanelLines } from './sidepanel.js';
import { participantChip, participantLines, workspaceDetail } from './topbar.js';
import { agentGrid } from './topgrid.js';
import { agentPlace, branchOf, placeLabel, type ProjectView } from './worktree-label.js';

const rules = path.win32;
const root = 'X:\\proj';
const container: RoomLocation = {
  root, cwd: root, dataDir: `${root}\\.roundtable`, registry: `${root}\\session.toml`,
  worktrees: {
    status: 'ok',
    entries: [
      { path: `${root}\\main`, outside: false, kind: 'branch', branch: 'main' },
      { path: `${root}\\014.06_worktree-labels`, outside: false, kind: 'branch', branch: '014.06_worktree-labels' },
      { path: `${root}\\bisect`, outside: false, kind: 'detached', commit: 'a'.repeat(40) },
      { path: 'X:\\elsewhere\\probe', outside: true, kind: 'branch', branch: 'probe-work' },
    ],
  },
};
const project: ProjectView = { location: container, rules };
const withTrees = (worktrees: RoomLocation['worktrees']): ProjectView => ({ location: { ...container, worktrees }, rules });
const checkout = withTrees({ status: 'ok', entries: [{ path: root, outside: false, kind: 'branch', branch: 'main' }] });

const git = (over: Partial<GitInfo> = {}): GitInfo => ({
  status: 'ok', root: null, worktree: null, branch: 'main', detached: false, head: 'abc1234', dirty: null, staged: null, modified: null, untracked: null, ahead: null, behind: null, checkedAt: null, ...over,
});
const noRepo = git({ status: 'not_a_repo', branch: null });
const noAnswer = git({ status: 'unavailable', branch: null });
// As the sampler does, a workspace Git answered for carries the work tree's top: here the session's folder itself.
const ws = (cwd: string | null, g: GitInfo | null = git()): WorkspaceInfo => ({
  model: 'claude-opus-5-5', cwd, cwdSource: 'claude-registry', observedAt: null,
  git: g !== null && g.status === 'ok' && g.root === null ? { ...g, root: cwd } : g,
});
const agent = (name: string, workspace: WorkspaceInfo | null): ParticipantState => ({
  name, harness: 'claude', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, inbox: { snapshot: 's', uncovered: 0, checkedAt: '2026-09-28T10:00:00Z' }, usage: null, ...(workspace ? { workspace } : {}),
});

test('an agent is placed in the deepest worktree that holds its folder, else the project folder, else outside', () => {
  const place = (cwd: string | null, g: GitInfo | null = git()) => agentPlace(ws(cwd, g), project);
  assert.deepEqual(agentPlace(ws(`${root}\\main\\src\\tui`, git({ root: `${root}\\main` })), project), { kind: 'worktree', name: 'main', detached: false, outside: false });
  assert.deepEqual(place(`${root.toLowerCase()}\\MAIN`), { kind: 'worktree', name: 'main', detached: false, outside: false }, 'Windows paths ignore case');
  assert.deepEqual(place('X:\\elsewhere\\probe\\x'), { kind: 'worktree', name: 'probe', detached: false, outside: true });
  assert.deepEqual(place(root, noAnswer), { kind: 'project' });
  assert.deepEqual(place(`${root}\\scratch\\notes`, null), { kind: 'project' });
  assert.deepEqual(place(`${root}\\main-notes`, noAnswer), { kind: 'project' }, 'a folder that only starts like a worktree is not in it');
  assert.deepEqual(place('C:\\Users\\you', noRepo), { kind: 'outside' });
  assert.deepEqual(place('C:\\other\\repo'), { kind: 'outside' }, 'Git answered there, and it is another repository');
});

test('Git’s real path wins over the folder the harness records, and a folder Git did not answer for is never called outside', () => {
  // The session was started through a junction: D:\dev points at X:\proj.
  const through = ws('D:\\dev\\main\\src', git({ root: `${root}\\main` }));
  assert.deepEqual(agentPlace(through, project), { kind: 'worktree', name: 'main', detached: false, outside: false });
  assert.deepEqual(agentPlace(ws('D:\\dev\\scratch', noAnswer), project), { kind: 'unknown' });
  assert.deepEqual(agentPlace(ws('D:\\dev\\scratch', null), project), { kind: 'unknown' });
});

test('detached comes from the session’s own sample when there is one, else from the worktree list', () => {
  const at = `${root}\\bisect`;
  assert.deepEqual(agentPlace(ws(at, git({ detached: true, branch: null })), project), { kind: 'worktree', name: 'bisect', detached: true, outside: false });
  assert.deepEqual(agentPlace(ws(at, git({ branch: 'fix' })), project), { kind: 'worktree', name: 'bisect', detached: false, outside: false }, 'switched to a branch since the list was read');
  assert.deepEqual(agentPlace(ws(`${root}\\main`, git({ detached: true, branch: null })), project), { kind: 'worktree', name: 'main', detached: true, outside: false });
  assert.deepEqual(agentPlace(ws(at, null), project), { kind: 'worktree', name: 'bisect', detached: true, outside: false });
  const live = (r: string, over: Partial<GitInfo>) => agentPlace(ws(at, git({ root: r, ...over })), project);
  assert.deepEqual(live(at, { branch: 'fix' }), { kind: 'worktree', name: 'bisect', detached: false, outside: false });
  // A submodule inside main is detached; main is not.
  assert.deepEqual(agentPlace(ws(`${root}\\main\\vendor`, git({ root: `${root}\\main\\vendor`, detached: true, branch: null })), project), { kind: 'worktree', name: 'main', detached: false, outside: false });
});

test('unknown is said when the folder is not known, and nothing when the project or its worktree list is not', () => {
  assert.deepEqual(agentPlace(ws(null), project), { kind: 'unknown' });
  assert.deepEqual(agentPlace(undefined, project), { kind: 'unknown' });
  assert.equal(agentPlace(ws(`${root}\\main`), withTrees({ status: 'unknown', reason: 'Git timed out.' })), null, 'the rows cannot tell an ordinary checkout from a project then');
  assert.equal(agentPlace(ws(`${root}\\main`), null), null);
});

test('the label puts its marks first and does not repeat a folder named like the branch shown', () => {
  const label = (cwd: string | null, g: GitInfo | null = git()) => placeLabel(agentPlace(ws(cwd, g), project), branchOf(ws(cwd, g)));
  assert.equal(label(`${root}\\main`), null);
  assert.equal(label(`${root}\\main`, git({ branch: 'hotfix' })), 'in main');
  assert.equal(label(`${root}\\bisect`, git({ detached: true, branch: null })), 'detached, in bisect');
  assert.equal(label('X:\\elsewhere\\probe', git({ branch: 'probe-work' })), 'outside, in probe');
  assert.equal(label('X:\\elsewhere\\probe', git({ branch: 'probe' })), 'outside');
  assert.equal(label(root, noAnswer), 'project folder');
  assert.equal(label('C:\\Users\\you', noRepo), 'outside the project');
  assert.equal(label(null), 'worktree ?');
  assert.equal(placeLabel({ kind: 'worktree', name: 'main', detached: false, outside: false }, null), 'in main', 'a row that shows no branch names the folder');
  assert.equal(placeLabel(null, 'main'), null);
});

test('an ordinary checkout with no linked worktrees shows its rows as before, whatever is known about an agent', () => {
  const crew = [
    agent('claude', ws(`${root}\\src`, git({ branch: 'feature/x', dirty: 3 }))),
    agent('agy', null),
    agent('away', ws('C:\\Users\\you', noRepo)),
    agent('lost', ws(null, null)),
  ];
  for (const p of crew) {
    assert.equal(agentPlace(p.workspace, checkout), null, p.name);
    assert.equal(lineText(participantChip(p, { stale: false, project: checkout, mono: false })), lineText(participantChip(p, { stale: false, project: null, mono: false })));
  }
  const grid = (view: ProjectView | null) => agentGrid(crew, { width: 100, stale: false, project: view, maxRows: 6 })!.map(lineText);
  assert.deepEqual(grid(checkout), grid(null));
  const panel = (view: ProjectView | null) => sidePanelLines(crew, [], { width: 34, height: 30, stale: false, project: view, mono: false, humanName: 'Kevin' }).map(lineText);
  assert.deepEqual(panel(checkout), panel(null));
});

const crew = [
  agent('claude', ws(`${root}\\014.06_worktree-labels`, git({ branch: 'fix/labels', dirty: 2 }))),
  agent('codex', ws(`${root}\\bisect`, git({ detached: true, branch: null }))),
  agent('scout', ws(`${root}\\scratch`, noAnswer)),
  agent('roamer', ws('C:\\Users\\you', noRepo)),
  agent('ghost', ws(null, null)),
];

test('at 80 columns the top bar grid shows every label, with no other field cut', () => {
  const rows = agentGrid(crew, { width: 80, stale: false, project, maxRows: 6 })!;
  const text = rows.map(lineText);
  for (const row of rows) assert.ok(lineCols(row) <= 80, lineText(row));
  assert.match(text[1]!, /claude +idle .*opus-5-5 +fix\/labels\*2 +in 014\.06_worktree-labels$/);
  assert.match(text[2]!, /codex +idle .*opus-5-5 +@abc1234 +detached, in bisect$/);
  assert.match(text[3]!, /scout +idle .*git \? +project folder$/);
  assert.match(text[4]!, /roamer +idle .*no git +outside the project$/);
  assert.match(text[5]!, /ghost +idle .*worktree \?$/);
  assert.ok(!text.join('\n').includes('…'));
});

test('a label too long for the grid goes, and the model comes back', () => {
  const long = withTrees({ status: 'ok', entries: [
    { path: `${root}\\main`, outside: false, kind: 'branch', branch: 'main' },
    { path: `${root}\\a-very-long-folder-name-for-one-task-in-progress`, outside: false, kind: 'branch', branch: 'task' },
  ] });
  const p = agent('claude', ws(`${root}\\a-very-long-folder-name-for-one-task-in-progress`, git({ branch: 'task' })));
  const row = agentGrid([p], { width: 60, stale: false, project: long, maxRows: 6 })!.map(lineText)[1]!;
  assert.match(row, /opus-5-5 +task$/);
  assert.deepEqual(agentGrid([p], { width: 60, stale: false, project: long, maxRows: 6 })!.map(lineText), agentGrid([p], { width: 60, stale: false, project: null, maxRows: 6 })!.map(lineText));
});

test('the compact fallback wraps whole chips at 80 columns, each with its label', () => {
  const lines = participantLines(crew, { width: 80, stale: false, project, mono: false, maxLines: 6 });
  const text = lines.map(lineText).join('\n');
  for (const line of lines) assert.ok(lineCols(line) <= 80);
  for (const label of ['in 014.06_worktree-labels', 'detached, in bisect', 'project folder', 'outside the project', 'worktree ?']) assert.ok(text.includes(label), label);
  assert.ok(!text.includes('…') && !/\+\d+ more/.test(text));
});

test('the compact fallback never hides an agent to make room for a label', () => {
  const hidden = (view: ProjectView | null, width: number) => /\+(\d+) more/.exec(participantLines(crew, { width, stale: false, project: view, mono: false, maxLines: 1 }).map(lineText).join('\n'))?.[1] ?? '0';
  for (const width of [80, 100, 120, 160]) assert.equal(hidden(project, width), hidden(null, width), `at ${width} columns`);
});

test('the left panel gives the label a row of its own, whole at the narrowest panel, and names the folder there', () => {
  assert.equal(leftPanelMinCols(DEFAULT_CONFIG.tuiPanelWidth, DEFAULT_CONFIG.tuiPanelBreakpoint), 90);
  const width = DEFAULT_CONFIG.tuiPanelWidth - 2;
  const same = agent('twin', ws(`${root}\\014.06_worktree-labels`, git({ branch: '014.06_worktree-labels' })));
  const text = sidePanelLines([...crew, same], [], { width, height: 60, stale: false, project, mono: false, humanName: 'Kevin' }).map(lineText);
  for (const label of ['  in 014.06_worktree-labels', '  detached, in bisect', '  project folder', '  outside the project', '  worktree ?']) assert.ok(text.includes(label), `${label}\n${text.join('\n')}`);
  assert.equal(text.filter((line) => line === '  in 014.06_worktree-labels').length, 2, 'named even when the branch has the same name');
});

test('/who still gives the full folder', () => {
  assert.match(workspaceDetail(ws(`${root}\\014.06_worktree-labels`)), /cwd X:\\proj\\014\.06_worktree-labels \(claude-registry\)/);
});
