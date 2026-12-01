// agy build qualification (ADR-0023): the room delivers only to agy builds it was qualified on, because its transport
// (`agy agentapi`) is undocumented and may change between builds. agy's version only changes when agy is relaunched,
// and a relaunch already needs a fresh join, so the join is where the build is checked.

/** agy reports its build as `cli-1.5.20` (ANTIGRAVITY_LS_VERSION); the qualified list holds plain versions. */
export function agyVersion(reported: string): string {
  return reported.trim().replace(/^cli-/i, '');
}

/** The comma-separated `agyQualifiedVersions` tunable, as a list. */
export function qualifiedAgyVersions(list: string): string[] {
  return list.split(',').map((v) => v.trim()).filter((v) => v !== '');
}

export function isQualifiedAgyVersion(reported: string, list: string): boolean {
  return qualifiedAgyVersions(list).includes(agyVersion(reported));
}
