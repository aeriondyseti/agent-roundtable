// The agy build a session reports at its join, kept with its handoff for diagnostics. The room accepts any build, as
// it does for Claude Code and Codex (ADR-0023, changed 2026-12-17): a transport change shows up as `failed` or
// `uncertain` at the send, never as a refused join.

/** agy reports its build as `cli-1.5.20` (ANTIGRAVITY_LS_VERSION); the handoff keeps the plain version. */
export function agyVersion(reported: string): string {
  return reported.trim().replace(/^cli-/i, '');
}
