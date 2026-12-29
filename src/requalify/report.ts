// The requalify report as people read it, and the exit code that goes with it.
import type { Report } from './types.js';

/** 0: nothing failed. 1: a check failed, or something the run created was not cleaned up. 2: the run could not complete. */
export function exitCode(report: Report): 0 | 1 | 2 {
  if (report.incomplete !== null) return 2;
  if (report.checks.some((c) => c.outcome === 'fail') || report.cleanup.some((e) => e.state !== 'cleaned')) return 1;
  return 0;
}

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

export function renderReport(report: Report): string {
  const lines = [
    `# Requalify ${report.harness} ${report.harnessVersion}`,
    '',
    `Run ${report.startedAt}; room ${report.roomVersion}; ${report.os}; Node ${report.node}; fixtures on ${report.requiredModel} only.`,
    `Fixtures: ${report.fixtures.length === 0 ? 'none started' : report.fixtures.map((f) => `${f.name} (${f.model ?? 'no reported model'})`).join(', ')}.`,
    '',
  ];
  if (report.incomplete !== null) lines.push(`**The run did not complete:** ${report.incomplete}.`, '');
  lines.push('## Checks', '', '| Check | Required | Outcome | Evidence | Detail |', '| --- | --- | --- | --- | --- |');
  for (const c of report.checks) {
    const live = c.evidence.filter((e) => e.kind === 'live').length;
    const evidence = c.evidence.length === 0 ? 'none' : `${live} live, ${c.evidence.length - live} simulated`;
    const plan = c.launchMode ? ` (${c.launchMode}, ${c.transport}, ${c.trials} planned)` : '';
    const next = c.outcome === 'fail' || c.outcome === 'unsupported' ? ` Affects: ${c.affects}. Next: ${c.nextStep}` : '';
    lines.push(`| ${cell(`${c.id}: ${c.title}${plan}`)} | ${c.required ? 'yes' : 'no'} | ${c.outcome} | ${evidence} | ${cell(c.detail + next)} |`);
  }
  lines.push('', '## Compared with the last qualified baseline', '');
  if (report.comparison === null) lines.push('There is no baseline for this harness yet, so nothing is compared.');
  else {
    const { baselineHarnessVersion, baselineAcceptedAt, changes } = report.comparison;
    lines.push(`Baseline: ${report.harness} ${baselineHarnessVersion}, accepted ${baselineAcceptedAt}. This run: ${report.harnessVersion}.`);
    if (changes.length === 0) lines.push('No check changed.');
    for (const change of changes) lines.push(`- ${change.id}: ${change.before ?? 'not in the baseline'} → ${change.after ?? 'not in this run'}`);
  }
  lines.push('', '## Created by this run', '');
  if (report.cleanup.length === 0) lines.push('The run created nothing.');
  else if (report.cleanup.every((e) => e.state === 'cleaned')) lines.push('Everything the run created was cleaned up.', '');
  else lines.push('**Not everything was cleaned up.**', '');
  for (const e of report.cleanup) lines.push(`- ${e.kind} ${e.label} (${e.id ?? 'no id reported'}): ${e.state}${e.detail === null ? '' : `, ${e.detail}`}`);
  return `${lines.join('\n')}\n`;
}
