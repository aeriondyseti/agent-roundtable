// 014.06: which worktree of the project an agent works in, as a short label for its row. Pure: it compares the
// session's working directory (already observed) with the project's worktrees (already read). It reads nothing.
import path from 'node:path';
import type { ProjectWorktree, RoomLocation, WorkspaceInfo } from '../contracts/workspace.js';
import { sanitize } from './format.js';

export type AgentPlace =
  /** In one of the project's worktrees. `only` = the project has no other, so the row needn't say it. */
  | { kind: 'worktree'; name: string; detached: boolean; outside: boolean; only: boolean }
  /** In the room root or a folder under it that is no worktree (a scratch folder). */
  | { kind: 'project' }
  /** Not under the room root and in none of the project's worktrees. */
  | { kind: 'outside' }
  /** The working directory or the project's worktrees could not be read. */
  | { kind: 'unknown' };

/** How paths compare on the machine the room runs on (`path.win32` ignores case; `path.posix` doesn't). */
export type PathRules = Pick<typeof path, 'relative' | 'isAbsolute' | 'basename' | 'sep'>;

function within(parent: string, child: string, rules: PathRules): boolean {
  const relative = rules.relative(parent, child);
  return relative === '' || (!rules.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${rules.sep}`));
}

/**
 * Where an agent is. Null when the room's location has not been read: then the row shows nothing about it, as
 * before this label existed, and never a guess.
 */
export function agentPlace(ws: WorkspaceInfo | null | undefined, location: RoomLocation | null, rules: PathRules): AgentPlace | null {
  if (location === null) return null;
  const cwd = ws?.cwd ?? null;
  if (cwd === null || location.worktrees.status === 'unknown') return { kind: 'unknown' };
  const entries = location.worktrees.entries;
  // The deepest worktree that holds the cwd: one worktree can sit inside another's folder.
  let home: ProjectWorktree | null = null;
  for (const entry of entries) {
    if (within(entry.path, cwd, rules) && (home === null || entry.path.length > home.path.length)) home = entry;
  }
  if (home !== null) return { kind: 'worktree', name: rules.basename(home.path), detached: home.kind === 'detached', outside: home.outside, only: entries.length === 1 };
  return within(location.root, cwd, rules) ? { kind: 'project' } : { kind: 'outside' };
}

/**
 * The label for an agent's row, or null when the row should say nothing: the location is not read, or the agent is
 * in the project's only worktree (an ordinary checkout looks as it always did). `branch` is the branch the row
 * already shows: a worktree named like its branch is not repeated, only its marks are.
 */
export function placeLabel(place: AgentPlace | null, branch: string | null): string | null {
  if (place === null) return null;
  switch (place.kind) {
    case 'project':
      return 'project folder';
    case 'outside':
      return 'outside the project';
    case 'unknown':
      return 'worktree ?';
    case 'worktree': {
      const marks = [place.detached ? 'detached' : null, place.outside ? 'outside' : null].filter((m) => m !== null);
      if (place.only && marks.length === 0) return null;
      const name = place.name === branch ? null : `in ${sanitize(place.name)}`;
      if (name === null) return marks.length > 0 ? `(${marks.join(', ')})` : null;
      return marks.length > 0 ? `${name} (${marks.join(', ')})` : name;
    }
  }
}

/** What the rows need to place an agent: the room's location as last read, and how its paths compare. */
export interface ProjectView {
  location: RoomLocation;
  rules: PathRules;
}

/** The place label for one agent's row; null when there is nothing to add (see placeLabel) or no project is known. */
export function rowPlace(ws: WorkspaceInfo | null | undefined, project: ProjectView | null): string | null {
  if (project === null) return null;
  const git = ws?.git ?? null;
  const branch = git !== null && git.status === 'ok' && !git.detached ? git.branch : null;
  return placeLabel(agentPlace(ws, project.location, project.rules), branch);
}
