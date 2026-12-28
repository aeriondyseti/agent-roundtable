// 014.06: which worktree of the project an agent works in, as a short label for its row. Pure: it compares what the
// room already observed about the session (its folder and Git's reading of it) with the project's worktrees (already
// read). It reads nothing.
import path from 'node:path';
import type { ProjectWorktree, RoomLocation, WorkspaceInfo } from '../contracts/workspace.js';
import { sanitize } from './format.js';

export type AgentPlace =
  /** In one of the project's worktrees. */
  | { kind: 'worktree'; name: string; detached: boolean; outside: boolean }
  /** In the room root or a folder under it that is no worktree (a scratch folder). */
  | { kind: 'project' }
  /** Not under the room root and in none of the project's worktrees. */
  | { kind: 'outside' }
  /** The session's folder could not be read, or could not be placed for sure. */
  | { kind: 'unknown' };

/** How paths compare on the machine the room runs on (`path.win32` ignores case; `path.posix` doesn't). */
export type PathRules = Pick<typeof path, 'relative' | 'isAbsolute' | 'basename' | 'sep'>;

/** What the rows need to place an agent: the room's location as last read, and how its paths compare. */
export interface ProjectView {
  location: RoomLocation;
  rules: PathRules;
}

function within(parent: string, child: string, rules: PathRules): boolean {
  const relative = rules.relative(parent, child);
  return relative === '' || (!rules.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${rules.sep}`));
}

/**
 * Where an agent is, or null when the rows should say nothing about it:
 * - no project is known (the location is not read, or its read failed outright);
 * - Git could not list the project's worktrees. The rows can't tell an ordinary checkout from a project then, so
 *   they add nothing; /where says that the list is unknown, and why;
 * - the project is an ordinary checkout, one worktree at the room root. Its rows look as they always did.
 */
export function agentPlace(ws: WorkspaceInfo | null | undefined, project: ProjectView | null): AgentPlace | null {
  if (project === null) return null;
  const { location, rules } = project;
  if (location.worktrees.status === 'unknown') return null;
  const entries = location.worktrees.entries;
  if (entries.length === 1 && rules.relative(location.root, entries[0]!.path) === '') return null;
  const cwd = ws?.cwd ?? null;
  if (cwd === null) return { kind: 'unknown' };
  const git = ws?.git ?? null;
  const sampled = git !== null && git.status === 'ok';
  // Git's own answer for the work tree is a real path, like the worktree list. The folder the harness records can go
  // through a junction or a symlink, so it is the fallback.
  const at = sampled && git.root !== null ? git.root : cwd;
  // The deepest worktree that holds it: one worktree can sit inside another's folder.
  let home: ProjectWorktree | null = null;
  for (const entry of entries) {
    if (within(entry.path, at, rules) && (home === null || entry.path.length > home.path.length)) home = entry;
  }
  if (home !== null) {
    // Whether it is detached now comes from the session's own sample when that sample is of this worktree (the list
    // is read less often). A sample of a repository nested in it, such as a submodule, says nothing about it.
    const own = sampled && git.root !== null && rules.relative(home.path, git.root) === '';
    return { kind: 'worktree', name: rules.basename(home.path), detached: own ? git.detached : home.kind === 'detached', outside: home.outside };
  }
  if (within(location.root, at, rules)) return { kind: 'project' };
  // Outside for sure only when Git answered for that folder. Otherwise the recorded folder may be another route into
  // the project, and saying "outside" would be a guess.
  return sampled || git?.status === 'not_a_repo' ? { kind: 'outside' } : { kind: 'unknown' };
}

/**
 * The label for an agent's row; null when there is nothing to add. The marks come first, so a cut-off label loses
 * the folder's name before it loses them. `shownBranch` is the branch the same row shows in full, or null: a
 * worktree named like it is not repeated, only its marks are.
 */
export function placeLabel(place: AgentPlace | null, shownBranch: string | null): string | null {
  if (place === null) return null;
  switch (place.kind) {
    case 'project':
      return 'project folder';
    case 'outside':
      return 'outside the project';
    case 'unknown':
      return 'worktree ?';
    case 'worktree': {
      const parts = [place.detached ? 'detached' : null, place.outside ? 'outside' : null, place.name === shownBranch ? null : `in ${sanitize(place.name)}`];
      const said = parts.filter((part) => part !== null);
      return said.length > 0 ? said.join(', ') : null;
    }
  }
}

/** The branch a row shows for this workspace, or null when it shows none (detached, not sampled, no repository). */
export function branchOf(ws: WorkspaceInfo | null | undefined): string | null {
  const git = ws?.git ?? null;
  return git !== null && git.status === 'ok' && !git.detached ? git.branch : null;
}
