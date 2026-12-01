// agy build qualification (ADR-0023): the room delivers only to agy builds it was qualified on, because its transport
// (`agy agentapi`) is undocumented and may change between builds. Both ends are checked: the recipient's build at
// its join (its version only changes on a relaunch, which needs a fresh join), and the `agy` executable the room runs
// to send, before a send (it can be updated in place while the room service runs).

/** agy reports its build as `cli-1.5.20` (ANTIGRAVITY_LS_VERSION); the qualified list holds plain versions. */
export function agyVersion(reported: string): string {
  return reported.trim().replace(/^cli-/i, '');
}

/** The comma-separated `agyQualifiedVersions` tunable, as a list. */
export function qualifiedAgyVersions(list: string): string[] {
  return list.split(',').map((v) => v.trim()).filter((v) => v !== '');
}

/** The version in `agy --version` output (`1.5.20`), or null. */
export function versionInOutput(output: string): string | null {
  const m = /\b(\d+\.\d+\.\d+)\b/.exec(output);
  return m ? m[1]! : null;
}

export function isQualifiedAgyVersion(reported: string, list: string): boolean {
  return qualifiedAgyVersions(list).includes(agyVersion(reported));
}
