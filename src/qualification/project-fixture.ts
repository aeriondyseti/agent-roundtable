// Disposable Git container for room tests and acceptance. Call createProjectFixture(base)
// under an existing scratch directory. Close clients and the service before awaiting cleanup().
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { roomGitEnvironment } from '../core/registry/root.js';

const exec = promisify(execFile);

export async function createProjectFixture(base: string) {
  const parent = await mkdtemp(join(await realpath(base), 'vpfix-container-'));
  const cleanup = () => rm(parent, { recursive: true, force: true, maxRetries: 5 });
  const root = join(parent, 'vpfix-project');
  const main = join(root, 'main');
  const task = join(root, 'task');
  const scratch = join(root, 'scratch files');
  const env = roomGitEnvironment(process.env);
  // Keep personal hooks and commit signing out of disposable repositories.
  env.GIT_CONFIG_GLOBAL = join(parent, 'unused.gitconfig');
  env.GIT_CONFIG_NOSYSTEM = '1';
  const git = async (...args: string[]) => {
    await exec('git', ['-C', root, ...args], { env, windowsHide: true });
  };
  try {
    await mkdir(scratch, { recursive: true });
    await git('init', '-q', '-b', 'main');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--allow-empty', '-m', 'fixture');
    await git('config', '--local', 'core.bare', 'true');
    await git('worktree', 'add', '-q', main, 'main');
    await git('worktree', 'add', '-q', '-b', 'task', task);
    return { root, main, task, scratch, git, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
