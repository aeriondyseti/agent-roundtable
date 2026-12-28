// 014.06: which worktree each agent is in, in the top bar, its compact fallback and the left panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { ParticipantState } from '../contracts/domain.js';
import type { GitInfo, RoomLocation, WorkspaceInfo } from '../contracts/workspace.js';
import { lineCols, lineText } from './format.js';
import { leftPanelMinCols, sidePanelLines } from './sidepanel.js';
import { participantChip, participantLines, workspaceDetail } from './topbar.js';
import { agentGrid } from './topgrid.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { agentPlace, placeLabel, rowPlace, type ProjectView } from './worktree-label.js';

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
const checkout: ProjectView = { location: { ...container, worktrees: { status: 'ok', entries: [{ path: root, outside: false, kind: 'branch', branch: 'main' }] } }, rules };

const git = (over: Partial<GitInfo> = {}): GitInfo => ({
  status: 'ok', root: null, worktree: null, branch: 'main', detached: false, head: 'abc1234', dirty: null, staged: null, modified: null, untracked: null, ahead: null, behind: null, checkedAt: null, ...over,
});
const ws = (cwd: string | null, g: GitInfo | null = git()): WorkspaceInfo => ({ model: 'claude-opus-5-5', cwd, cwdSource: 'claude-registry', git: g, observedAt: null });
const agent = (name: string, workspace: WorkspaceInfo | null): ParticipantState => ({
  name, harness: 'claude', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, usage: null, ...(workspace ? { workspace } : {}),
});

test('an agent is placed in the deepest worktree that holds its folder, else the project folder, else outside', () => {
  const place = (cwd: string | null) => agentPlace(ws(cwd), container, rules);
  assert.deepEqual(place(`${root}\\main\\src\\tui`), { kind: 'worktree', name: 'main', detached: false, outside: false, only: false });
  assert.deepEqual(place(`${root.toLowerCase()}\\MAIN`), { kind: 'worktree', name: 'main', detached: false, outside: false, only: false }, 'Windows paths ignore case');
  assert.deepEqual(place(`${root}\\bisect`), { kind: 'worktree', name: 'bisect', detached: true, outside: false, only: false });
  assert.deepEqual(place('X:\\elsewhere\\probe\\x'), { kind: 'worktree', name: 'probe', detached: false, outside: true, only: false });
  assert.deepEqual(place(root), { kind: 'project' });
  assert.deepEqual(place(`${root}\\scratch\\notes`), { kind: 'project' });
  assert.deepEqual(place(`${root}\\main-notes`), { kind: 'project' }, 'a folder that only starts like a worktree is not in it');
  assert.deepEqual(place('C:\\Users\\you'), { kind: 'outside' });
  assert.deepEqual(place(null), { kind: 'unknown' });
  assert.deepEqual(agentPlace(undefined, container, rules), { kind: 'unknown' });
  assert.deepEqual(agentPlace(ws(`${root}\\main`), { ...container, worktrees: { status: 'unknown', reason: 'Git timed out.' } }, rules), { kind: 'unknown' });
  assert.equal(agentPlace(ws(`${root}\\main`), null, rules), null, 'not read is not unknown: the row says nothing');
});

test('the label names what the row does not already say, and marks detached and outside worktrees', () => {
  const label = (cwd: string | null, g: GitInfo | null = git()) => rowPlace(ws(cwd, g), project);
  assert.equal(label(`${root}\\main`), null, 'the folder is named like the branch the row shows');
  assert.equal(label(`${root}\\main`, git({ branch: 'hotfix' })), 'in main');
  assert.equal(label(`${root}\\bisect`, git({ detached: true, branch: null })), 'in bisect (detached)');
  assert.equal(label('X:\\elsewhere\\probe', git({ branch: 'probe-work' })), 'in probe (outside)');
  assert.equal(label('X:\\elsewhere\\probe', git({ branch: 'probe' })), '(outside)');
  assert.equal(label(root, git({ status: 'unavailable', branch: null })), 'project folder');
  assert.equal(label(`${root}\\scratch`, null), 'project folder');
  assert.equal(label('C:\\Users\\you', git({ status: 'not_a_repo', branch: null })), 'outside the project');
  assert.equal(label(null), 'worktree ?');
  assert.equal(placeLabel(null, 'main'), null);
});

test('an ordinary checkout with no linked worktrees shows its rows as before', () => {
  const p = agent('claude', ws(`${root}\\src`, git({ branch: 'feature/x', dirty: 3 })));
  const before = { chip: lineText(participantChip(p, { stale: false, project: null, mono: false })), grid: agentGrid([p], { width: 100, stale: false, project: null, maxRows: 6 })!.map(lineText) };
  assert.equal(lineText(participantChip(p, { stale: false, project: checkout, mono: false })), before.chip);
  assert.deepEqual(agentGrid([p], { width: 100, stale: false, project: checkout, maxRows: 6 })!.map(lineText), before.grid);
  const panel = (view: ProjectView | null) => sidePanelLines([p], [], { width: 34, height: 20, stale: false, project: view, mono: false, humanName: 'Kevin' }).map(lineText);
  assert.deepEqual(panel(checkout), panel(null));
});

const crew = [
  agent('claude', ws(`${root}\\014.06_worktree-labels`, git({ branch: 'fix/labels', dirty: 2 }))),
  agent('codex', ws(`${root}\\bisect`, git({ detached: true, branch: null }))),
  agent('scout', ws(`${root}\\scratch`, git({ status: 'unavailable', branch: null }))),
  agent('roamer', ws('C:\\Users\\you', git({ status: 'not_a_repo', branch: null }))),
  agent('ghost', ws(null, null)),
];

test('at 80 columns the top bar grid shows every label, with no other field cut', () => {
  const rows = agentGrid(crew, { width: 80, stale: false, project, maxRows: 6 })!;
  const text = rows.map(lineText);
  for (const row of rows) assert.ok(lineCols(row) <= 80, lineText(row));
  assert.match(text[1]!, /claude +idle .*fix\/labels\*2 +in 014\.06_worktree-labels$/);
  assert.match(text[2]!, /codex +idle .*@abc1234 +in bisect \(detached\)$/);
  assert.match(text[3]!, /scout +idle .*git \? +project folder$/);
  assert.match(text[4]!, /roamer +idle .*no git +outside the project$/);
  assert.match(text[5]!, /ghost +idle .*worktree \?$/);
  assert.ok(!text.join('\n').includes('…'));
});

test('the compact fallback wraps whole chips at 80 columns, each with its label', () => {
  const lines = participantLines(crew, { width: 80, stale: false, project, mono: false, maxLines: 6 });
  const text = lines.map(lineText).join('\n');
  for (const line of lines) assert.ok(lineCols(line) <= 80);
  for (const label of ['in 014.06_worktree-labels', 'in bisect (detached)', 'project folder', 'outside the project', 'worktree ?']) assert.ok(text.includes(label), label);
  assert.ok(!text.includes('…') && !/\+\d+ more/.test(text));
});

test('the left panel gives the label a row of its own, whole at the narrowest panel', () => {
  const total = leftPanelMinCols(DEFAULT_CONFIG.tuiPanelWidth, DEFAULT_CONFIG.tuiPanelBreakpoint);
  assert.equal(total, 90);
  const width = DEFAULT_CONFIG.tuiPanelWidth - 2;
  const text = sidePanelLines(crew, [], { width, height: 40, stale: false, project, mono: false, humanName: 'Kevin' }).map(lineText);
  for (const label of ['  in 014.06_worktree-labels', '  in bisect (detached)', '  project folder', '  outside the project', '  worktree ?']) assert.ok(text.includes(label), `${label}\n${text.join('\n')}`);
});

test('/who still gives the full folder', () => {
  assert.match(workspaceDetail(ws(`${root}\\014.06_worktree-labels`)), /cwd X:\\proj\\014\.06_worktree-labels \(claude-registry\)/);
});
