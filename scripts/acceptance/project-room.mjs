// Live check (opt-in): one room for a whole project. A throwaway repository container gets one Claude fixture in its
// `main` worktree and one Codex fixture in its `task` worktree. ROUNDTABLE_ROOT is unset everywhere, so each side has
// to find the room from its own folder. The check passes when both resolve the container as the room, the roster
// read from the container folder holds both, and one message goes each way between the worktrees.
//
//   npm test                                   (builds dist/)
//   node scripts/acceptance/project-room.mjs   [--claude-in main|container|scratch] [--codex-only] [--keep] [--container <path>]
//
// `--codex-only` puts a second Codex fixture where the Claude fixture would start. Claude Code refuses to start in a
// Git project it doesn't trust yet, and a container made for one run can't be trusted ahead of time, so the Claude
// half needs Kevin to accept the trust prompt (see the chore `project-room-live-check`): `--keep` leaves the
// container's folder, and `--container <path>` runs the check in a container an earlier run left. The sessions and
// the room's own files are removed either way.
//
// The container is made under VP_FIXTURE_BASE, else the OS temp folder. If
// Claude refuses the workspace, the run says so and fails; it never changes a trust setting. It uses a little of
// each harness's quota. It removes only the sessions and folders it made (`--keep` leaves them, and says where).
import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { start as startClaude } from './claude-fixture.mjs';
import { start as startCodex } from './codex-fixture.mjs';

const run = promisify(execFile);
const keep = process.argv.includes('--keep');
const codexOnly = process.argv.includes('--codex-only');
const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
// Where the first fixture starts: the main worktree (the default), the container folder, or its scratch folder.
const claudeIn = option('--claude-in') ?? 'main';
const kept = option('--container');
if (!['container', 'scratch', 'main'].includes(claudeIn)) throw new Error('--claude-in takes container, scratch or main');
// A pinned root would hide broken discovery: nothing in this run, or started by it, may carry one.
delete process.env.ROUNDTABLE_ROOT;
const dist = resolve('dist/cli/main.js');
const load = (file) => import(pathToFileURL(resolve('dist', file)).href);
const { RoomClient } = await load('ipc/client.js');
const { createProjectFixture } = await load('qualification/project-fixture.js');

const stage = (text) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cli = async (cwd, ...args) => JSON.parse((await run(process.execPath, [dist, ...args, '--json'], { cwd, env: process.env, windowsHide: true })).stdout);

// Only a container this script made is reused: its folders carry the fixture's own names.
if (kept !== null && !(basename(resolve(kept)) === 'vpfix-project' && basename(dirname(resolve(kept))).startsWith('vpfix-container-'))) throw new Error('--container takes the vpfix-project folder that a run with --keep printed');
const project = kept !== null
  ? { root: resolve(kept), main: join(resolve(kept), 'main'), task: join(resolve(kept), 'task'), scratch: join(resolve(kept), 'scratch files'), cleanup: async () => {} }
  : await createProjectFixture(process.env.VP_FIXTURE_BASE ?? tmpdir());
const leaveFolder = keep || kept !== null;
stage(`container ${project.root} (worktrees main, task; a scratch folder)`);
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  stage(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
const first = codexOnly ? 'fxcodexa' : 'fxclaude';
let client; let claude; let codex; let failure = null;
try {
  // 1. Every folder of the project names the container as the room root, with no service started.
  for (const [label, cwd] of [['container', project.root], ['scratch', project.scratch], ['main', project.main], ['task', project.task]]) {
    const where = await cli(cwd, 'where');
    check(`where from ${label}`, resolve(where.root) === resolve(project.root), where.root);
  }
  client = await RoomClient.connect(project.root, { client: 'tui' });
  const roster = async () => (await client.request('who', {})).participants;
  const whoIs = async (name, sessionId) => (await roster()).some((p) => p.name === name && p.sessionId === sessionId);

  // 2. Each fixture joins by itself from its own worktree.
  const firstCwd = { container: project.root, scratch: project.scratch, main: project.main }[claudeIn];
  stage(`starting the ${codexOnly ? 'first Codex' : 'Claude'} fixture in the ${claudeIn} folder (waits up to 120 s for its join)`);
  claude = codexOnly
    ? await startCodex({ name: first, root: project.root, cwd: firstCwd, pinRoot: false, dist })
    : await startClaude({ name: first, root: project.root, cwd: firstCwd, pinRoot: false, dist, whoIs });
  check(`${codexOnly ? 'first Codex' : 'Claude'} fixture joined from the ${claudeIn} folder`, await whoIs(first, claude.sessionId), claude.sessionId);
  stage('starting the Codex fixture in task (waits up to 90 s for its join)');
  codex = await startCodex({ name: 'fxcodex', root: project.root, cwd: project.task, pinRoot: false, dist });
  check('Codex fixture joined from task', await whoIs('fxcodex', codex.sessionId), codex.sessionId);

  // 3. One roster, read from the container folder by a separate process.
  const who = await cli(project.root, 'who');
  const names = who.participants.map((p) => p.name).sort();
  check('roster read from the container folder', names.join(',') === [first, 'fxcodex'].sort().join(','), names.join(', '));

  // 4. One message each way. The human asks each fixture to ping the other; a fixture's "ping" is the peer message.
  const history = async () => (await client.request('read', { afterSeq: 0, limit: 100 })).items.map((i) => i.message);
  const crossed = async (from, to) => (await history()).find((m) => m.from?.name === from && m.to?.includes(to) && /^ping$/i.test(m.body.trim())) ?? null;
  for (const [from, to] of [[first, 'fxcodex'], ['fxcodex', first]]) {
    await client.request('send', { caller: { kind: 'human' }, body: `RELAY ${to}`, to: [from], clientMessageId: `project-room-${from}-${Date.now()}` });
    const deadline = Date.now() + 120_000; let message = null; let state = null; let noted = Date.now();
    while (Date.now() < deadline) {
      message ??= await crossed(from, to);
      if (message) {
        state = (await client.request('deliveries', { messageId: message.id })).deliveries.find((d) => d.recipient === to)?.state ?? null;
        if (state === 'submitted' || state === 'replied') break;
      }
      await sleep(1000);
      if (Date.now() - noted >= 15_000 && (noted = Date.now())) stage(`waiting for ${from} → ${to} (${Math.round((deadline - Date.now()) / 1000)} s left; ${message ? `delivery ${state}` : 'not sent yet'})`);
    }
    check(`${from} → ${to} across worktrees`, state === 'submitted' || state === 'replied', message ? `#${message.seq} delivery ${state}` : 'never sent');
  }
} catch (error) {
  failure = error;
  stage(`FAIL ${error.message}`);
  if (/trust/i.test(String(error.message) + String(error.stderr ?? ''))) stage('Claude refused the workspace. This run changes no trust setting: see plan/chores/project-room-live-check.md, or use --codex-only.');
} finally {
  const left = [];
  await claude?.stop().catch((e) => left.push(`first fixture: ${e.message}`));
  await codex?.stop().catch((e) => left.push(`Codex fixture: ${e.message}`));
  if (client) await client.request('shutdown', { caller: { kind: 'human' } }).catch((e) => left.push(`room service: ${e.message}`));
  client?.close();
  await sleep(1000); // the service lets go of its files
  if (leaveFolder) {
    // The folder stays for a later run; the room this run made in it does not.
    for (const name of ['.roundtable', 'session.toml', `.mcp-${first}.json`]) await rm(join(project.root, name), { recursive: true, force: true }).catch((e) => left.push(`${name}: ${e.message}`));
    stage(`left the container for a later run: ${project.root}`);
  } else {
    await project.cleanup().catch((e) => left.push(`${project.root}: ${e.message}`));
  }
  check('cleanup', left.length === 0, left.length ? `left behind: ${left.join('; ')}` : `no fixture session, thread or room file left${leaveFolder ? '' : ', and no folder'}`);
}
const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: failure === null && failed.length === 0, checks, error: failure?.message ?? null }, null, 1));
process.exit(failure === null && failed.length === 0 ? 0 : 1);
