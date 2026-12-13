import { readFileSync, statSync } from 'node:fs';
import { compare } from './report.js';
import { demo } from './index.js';

const usage = 'node evaluation/cli.js [--json] [--label VERSION] [--against REPORT.json | --dry-run]';
const args = process.argv.slice(2);
const json = args.includes('--json');
if (json) args.splice(args.indexOf('--json'), 1);
const percent = n => (100 * n).toFixed(2) + '%';
function print(report) {
  console.log(`Synthetic local checks: ${report.baseline.policy} → ${report.current.policy} (no model calls)`);
  for (const [group, result] of Object.entries(report.current.groups)) {
    const before = report.baseline.groups[group];
    console.log(`${group}: ${before.passed}/${before.total} → ${result.passed}/${result.total}`);
    for (const row of result.rows) if (!row.pass) console.log(`  FAIL ${row.id}`);
    if (group === 'recall') {
      for (const k of ['precision','recall','reciprocalRank']) console.log(`  ${k}@60: ${percent(before[k])} → ${percent(result[k])}`);
    }
  }
  for (const c of report.changes) console.log(`${c.change}: ${c.group}/${c.id}`);
}

try {
  if (args.length === 1 && args[0] === '--dry-run') {
    const result = demo();
    console.log(json ? JSON.stringify(result) : `Synthetic Dream: ${result.before} → ${result.after}; ${result.changes.length} duplicates, ${result.skipped.protected} protected; no writes or model calls.`);
  } else {
    let reference, label;
    if (args.includes('--label')) {
      [, label] = args.splice(args.indexOf('--label'), 2);
      if (!label || !/^[\w][\w.-]{0,63}$/u.test(label)) throw new Error();
    }
    if (args.length) {
      if (args.length !== 2 || args[0] !== '--against') throw new Error();
      const stat = statSync(args[1]);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
      reference = JSON.parse(readFileSync(args[1], 'utf8'));
    }
    const result = compare(reference);
    if (label) result.current.policy = label;
    if (json) console.log(JSON.stringify(result)); else print(result);
    if (result.changes.some(c => c.change === 'regressed') || Object.values(result.current.groups).some(g => g.passed < g.total)) process.exitCode = 1;
  }
} catch {
  console.error(`Could not evaluate. Check arguments and baseline schema/dataset. Usage: ${usage}`);
  process.exitCode = 2;
}
