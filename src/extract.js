import path from 'node:path';
import { walk } from './files.js';
import { parseProto } from './proto.js';
import { findUnits, unitOf } from './units.js';
import { isGenerated, isTestFile } from './generated.js';
import { findServers, findClients, resolveServiceName } from './patterns.js';
import { findWiring, findDeployments } from './wiring.js';

// Reads a repo and returns its service graph:
//   units    deployable directories
//   services proto service -> the unit that implements it
//   edges    from -> to, with kind, confidence and file:line evidence
//   notes    things worth a human look (unresolved calls, unused wiring)
// http(s) values are HTTP; ws(s) values are WebSocket; anything else is just wiring.
const schemeKind = (scheme) => (/^https?$/.test(scheme ?? '') ? 'http' : /^wss?$/.test(scheme ?? '') ? 'ws' : 'wiring');

export function extract(root, { includeDeclared = false } = {}) {
  const files = walk(root);
  const units = findUnits(files);
  // A Deployment with no Dockerfile (a Jib or buildpack build) still deploys a
  // service: adopt the directory with the same name as its unit root.
  const normalise = (s) => s.toLowerCase().replace(/[-_]/g, '');
  const dirs = new Set(files.map((f) => f.rel.split('/').slice(0, -1).join('/')).filter(Boolean));
  for (const name of findDeployments(files)) {
    if (units.some((u) => u.name === name)) continue;
    const match = [...dirs].filter((d) => normalise(d.split('/').pop()) === normalise(name) && !units.some((u) => d === u.root || d.startsWith(u.root + '/'))).sort((a, b) => a.length - b.length)[0];
    if (match) units.push({ name, root: match });
  }
  units.sort((a, b) => b.root.length - a.root.length);

  const protoServices = new Map();
  for (const f of files.filter((x) => x.rel.endsWith('.proto'))) {
    // grpc.health.v1 and friends are infrastructure, not an application's services.
    for (const s of parseProto(f.text)) if (!/^grpc\.(health|reflection)\b/.test(s.package) && !protoServices.has(s.name)) protoServices.set(s.name, s);
  }

  const code = files
    .map((f) => ({ ...f, ext: path.posix.extname(f.rel), unit: unitOf(units, f.rel) }))
    .filter((f) => f.unit && !isGenerated(f.rel, f.text) && !isTestFile(f.rel));

  // Who implements each proto service.
  const servers = new Map();
  const notes = { unresolvedCalls: [], wiringNotReadByCode: [], ambiguousServers: [] };
  for (const f of code) {
    for (const h of findServers(f.ext, f.text)) {
      if (!protoServices.has(h.service)) continue;
      const known = servers.get(h.service);
      if (!known) servers.set(h.service, { unit: f.unit.name, file: f.rel, line: h.line });
      else if (known.unit !== f.unit.name) notes.ambiguousServers.push({ service: h.service, units: [known.unit, f.unit.name] });
    }
  }

  const edges = new Map();
  const addEvidence = (from, to, kind, confidence, ev) => {
    const key = `${from}>${to}`;
    const e = edges.get(key) ?? { from, to, kind, confidence, evidence: [] };
    if (ev.infra) e.targetKind = 'infra';
    delete ev.infra;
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
    const ev0 = { infra: w.infra };
    const readers = owner
      ? files.filter((f) => f.rel.startsWith(owner.root + '/') && f.rel !== w.file && !isGenerated(f.rel, f.text) && new RegExp(`\\b${w.envVar}\\b`).test(f.text))
      : [];
    if (!readers.length) {
      notes.wiringNotReadByCode.push(w);
      if (includeDeclared) {
        addEvidence(w.owner, w.target, schemeKind(w.scheme), 'declared', { ...ev0, file: w.file, line: w.line, snippet: w.snippet });
      }
      continue;
    }
    const hit = readers[0];
    const line = hit.text.split(/\r?\n/).findIndex((l) => new RegExp(`\\b${w.envVar}\\b`).test(l)) + 1;
    addEvidence(w.owner, w.target, 'wiring', 'inferred', { ...ev0, file: hit.rel, line, snippet: `reads ${w.envVar}`, wiredIn: `${w.file}:${w.line}` });
    // A URL scheme in the value, or a reader line that mentions http, sets the protocol.
    const e = edges.get(`${w.owner}>${w.target}`);
    if (e.kind === 'wiring') {
      const k = schemeKind(w.scheme);
      if (k !== 'wiring') e.kind = k;
      else if (/http/i.test(hit.text.split(/\r?\n/).slice(Math.max(0, line - 3), line + 1).join(' '))) e.kind = 'http';
    }
  }

  // A unit whose Dockerfile starts from a database or broker image is infrastructure, so edges
  // to it are reported but not counted as calls between application services.
  const DATASTORE_IMAGE = /^(?:[\w.-]+\/)*(postgres|postgis|mysql|mariadb|mongo|redis|valkey|memcached|cassandra|rabbitmq|kafka|elasticsearch|opensearch|cockroach|couchdb|influxdb|nats)\b/i;
  const infraUnits = new Set(units.filter((u) => files.some((f) => /(^|\/)Dockerfile(\.|$)/.test(f.rel) && f.rel.startsWith(u.root + '/') && [...f.text.matchAll(/^\s*FROM\s+(?:--\S+\s+)*(\S+)/gim)].some((m) => DATASTORE_IMAGE.test(m[1])))).map((u) => u.name));
  for (const e of edges.values()) if (infraUnits.has(e.to)) e.targetKind = 'infra';

  return {
    root: path.basename(path.resolve(root)),
    ...(units.length ? {} : { warning: 'No Dockerfile found, so no deployable units. callmap treats a directory with a Dockerfile as a service.' }),
    units: units.map((u) => u.name).sort(),
    services: Object.fromEntries([...servers].map(([s, v]) => [s, v.unit]).sort()),
    edges: [...edges.values()].sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to)),
    notes,
  };
}
