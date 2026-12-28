// node test/compare.mjs <reference.json> <candidate.json>: fails on any difference in what PMIS produced.
import { readFileSync } from 'node:fs';

const [reference, candidate] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
const differences = [];
function walk(a, b, at) {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], `${at}/${key}`);
  } else if (a !== b) {
    let i = 0;
    while (typeof a === 'string' && typeof b === 'string' && a[i] === b[i]) i++;
    const show = (v) => (typeof v === 'string' ? v.slice(Math.max(0, i - 60), i + 120) : String(v));
    differences.push(`${at}\n  reference: ${show(a)}\n  candidate: ${show(b)}`);
  }
}
walk(reference, candidate, '');
if (differences.length) {
  console.error(differences.join('\n'));
  process.exit(1);
}
console.log(`Identical: ${process.argv[3]} matches ${process.argv[2]}`);
