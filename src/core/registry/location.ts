import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectWorktree, RoomLocation } from '../../contracts/workspace.js';
import type { RoomConfig } from '../config.js';
import { roomGitEnvironment } from './root.js';

const exec = promisify(execFile);
type Limits = Pick<RoomConfig, 'workspaceTimeoutMs' | 'workspaceGitMaxBytes'>;

/** With -z, fields end in NUL and records in a second NUL. Paths may contain newlines. */
export function parseWorktrees(root: string, output: string): RoomLocation['worktrees'] {
  const malformed = { status: 'unknown', reason: 'Git returned an incomplete or invalid worktree list.' } as const;
  if (!output.endsWith('\0\0')) return malformed;
  const entries: ProjectWorktree[] = [];
  for (const record of output.slice(0, -2).split('\0\0')) {
    const [first, ...fields] = record.split('\0');
    if (!first?.startsWith('worktree ')) return malformed;
    const dir = first.slice('worktree '.length);
    if (!path.isAbsolute(dir)) return malformed;
    if (fields.includes('bare')) continue;
    const relative = path.relative(root, dir);
    const outside = path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep);
    const location = { path: path.normalize(dir), outside };
    const branch = fields.find(field => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length);
    if (fields.includes('detached')) {
      const commit = fields.find(field => field.startsWith('HEAD '))?.slice('HEAD '.length);
      if (branch || !commit || /^0+$/.test(commit) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return malformed;
      entries.push({ ...location, kind: 'detached', commit });
    } else if (branch) {
      entries.push({ ...location, kind: 'branch', branch });
    } else {
      return malformed;
    }
  }
  return { status: 'ok', entries };
}

async function inventory(root: string, limits: Limits): Promise<RoomLocation['worktrees']> {
  try {
    const { stdout } = await exec('git', ['--no-optional-locks', '-C', root, 'worktree', 'list', '--porcelain', '-z'], {
      env: { ...roomGitEnvironment(process.env), GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true, timeout: limits.workspaceTimeoutMs, maxBuffer: limits.workspaceGitMaxBytes,
    });
    return parseWorktrees(root, stdout);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    const reason = failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'The worktree list exceeded the output limit.'
      : failure.killed ? 'Git timed out.'
      : failure.code === 'ENOENT' ? 'Git was not found.'
      : 'Git could not list worktrees at the room root.';
    return { status: 'unknown', reason };
  }
}

/** Describe a resolved room without opening its registry, ledger or service. */
export async function readRoomLocation(root: string, cwd: string, limits: Limits): Promise<RoomLocation> {
  return {
    root, cwd, dataDir: path.join(root, '.roundtable'), registry: path.join(root, 'session.toml'),
    worktrees: await inventory(root, limits),
  };
}
