import path from 'node:path';
import { walk } from './files.js';
import { parseProto } from './proto.js';
import { findUnits, unitOf } from './units.js';
import { isGenerated, isTestFile } from './generated.js';
import { findServers, findClients, resolveServiceName } from './patterns.js';
import { findWiring } from './wiring.js';

// Reads a repo and returns its service graph:
//   units    deployable directories
//   services proto service -> the unit that implements it
//   edges    from -> to, with kind, confidence and file:line evidence
//   notes    things worth a human look (unresolved calls, unused wiring)
export function extract(root, { includeDeclared = false } = {}) {
  const files = walk(root);
  const units = findUnits(files);

  const protoServices = new Map();
  for (const f of files.filter((x) => x.rel.endsWith('.proto'))) {
    for (const s of parseProto(f.text)) if (!protoServices.has(s.name)) protoServices.set(s.name, s);
  }

  const code = files
    .map((f) => ({ ...f, ext: path.posix.extname(f.rel), unit: unitOf(units, f.rel) }))
    .filter((f) => f.unit && !isGenerated(f.rel, f.text) && !isTestFile(f.rel));

  // Who implements each proto service.
  const servers = new Map();
  for (const f of code) {
    for (const h of findServers(f.ext, f.text)) {
      if (protoServices.has(h.service) && !servers.has(h.service)) servers.set(h.service, { unit: f.unit.name, file: f.rel, line: h.line });
    }
  }

  const edges = new Map();
  const notes = { unresolvedCalls: [], wiringNotReadByCode: [] };
  const addEvidence = (from, to, kind, confidence, ev) => {
    const key = `${from}>${to}`;
    const e = edges.get(key) ?? { from, to, kind, confidence, evidence: [] };
    if (kind === 'grpc') { e.kind = 'grpc'; e.confidence = 'resolved'; }
    e.evidence.push(ev);
    edges.set(key, e);
  };

  // gRPC client calls in hand-written code.
  for (const f of code) {
    for (const h of findClients(f.ext, f.text)) {
      const name = resolveServiceName(h.service, protoServices);
      if (!name) continue;
      h.service = name;
      const server = servers.get(name);
      if (!server) { notes.unresolvedCalls.push({ unit: f.unit.name, service: name, file: f.rel, line: h.line }); continue; }
      if (server.unit === f.unit.name) continue;
      addEvidence(f.unit.name, server.unit, 'grpc', 'resolved', { file: f.rel, line: h.line, snippet: h.snippet, service: h.service });
    }
  }

  // Wiring, kept only where the owning unit's own files read the env var.
  const wiring = findWiring(files, units.map((u) => u.name));
  for (const w of wiring) {
    const owner = units.find((u) => u.name === w.owner);
    const readers = owner
      ? files.filter((f) => f.rel.startsWith(owner.root + '/') && f.rel !== w.file && !isGenerated(f.rel, f.text) && new RegExp(`\\b${w.envVar}\\b`).test(f.text))
      : [];
    if (!readers.length) {
      notes.wiringNotReadByCode.push(w);
      if (includeDeclared) {
        const kind = /^https?$/.test(w.scheme ?? '') ? 'http' : 'wiring';
        addEvidence(w.owner, w.target, kind, 'declared', { file: w.file, line: w.line, snippet: w.snippet });
      }
      continue;
    }
    const hit = readers[0];
    const line = hit.text.split(/\r?\n/).findIndex((l) => new RegExp(`\\b${w.envVar}\\b`).test(l)) + 1;
    addEvidence(w.owner, w.target, 'wiring', 'inferred', { file: hit.rel, line, snippet: `reads ${w.envVar}`, wiredIn: `${w.file}:${w.line}` });
    // An http(s):// value, or a reader line that mentions http, makes it an HTTP edge.
    const e = edges.get(`${w.owner}>${w.target}`);
    if (e.kind === 'wiring' && (/^https?$/.test(w.scheme ?? '') || /http/i.test(hit.text.split(/\r?\n/)[line - 1] ?? ''))) e.kind = 'http';
  }

  return {
    root: path.basename(path.resolve(root)),
    units: units.map((u) => u.name).sort(),
    services: Object.fromEntries([...servers].map(([s, v]) => [s, v.unit]).sort()),
    edges: [...edges.values()].sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to)),
    notes,
  };
}
