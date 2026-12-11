#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { extract } from './extract.js';
import { score } from './score.js';

const args = process.argv.slice(2);
const includeDeclared = args.includes('--declared');
const [cmd, a, b, c] = args.filter((x) => x !== '--declared');
const pct = (n) => `${(n * 100).toFixed(0)}%`;

function usage() {
  console.error('usage:\n  callmap extract <repo> [-o out.json] [--declared]\n  callmap score <out.json> <truth.json>');
  process.exit(2);
}

if (cmd === 'extract' && a) {
  const result = extract(a, { includeDeclared });
  const outPath = b === '-o' ? c : null;
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
  }
  console.log(`${result.units.length} units, ${Object.keys(result.services).length} proto services, ${result.edges.length} edges`);
  for (const e of result.edges) {
    const ev = e.evidence[0];
    console.log(`  ${e.from} -> ${e.to}  [${e.kind}, ${e.confidence}]  ${ev.file}:${ev.line}`);
  }
  if (result.notes.unresolvedCalls.length) console.log(`  ${result.notes.unresolvedCalls.length} call(s) to a proto service with no implementation found`);
  if (result.notes.wiringNotReadByCode.length) console.log(`  ${result.notes.wiringNotReadByCode.length} wired env var(s) never read by the owner's code`);
} else if (cmd === 'score' && a && b) {
  const s = score(JSON.parse(fs.readFileSync(a, 'utf8')), JSON.parse(fs.readFileSync(b, 'utf8')));
  console.log(`edges found ${s.found}/${s.total} (recall ${pct(s.recall)}, precision ${pct(s.precision)})`);
  console.log(`  gRPC ${s.grpc.found}/${s.grpc.total}   HTTP ${s.http.found}/${s.http.total}   kind correct ${s.kindMatches}/${s.found}`);
  if (s.missing.length) console.log(`  missing: ${s.missing.join(', ')}`);
  if (s.extra.length) console.log(`  not in truth: ${s.extra.join(', ')}`);
  process.exit(s.found === s.total && !s.extra.length ? 0 : 1);
} else usage();
