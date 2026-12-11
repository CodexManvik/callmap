import { parseAllDocuments, LineCounter } from 'yaml';

// Deployment wiring: an env var on a Kubernetes Deployment or a Docker
// Compose service whose value names another unit, such as
// CURRENCY_SERVICE_ADDR=currencyservice:7000. It says who is *configured* to
// talk to whom. extract.js keeps it only where the owner's own code reads the
// variable, so unused config doesn't become an edge.

const TELEMETRY = /^OTEL_/; // every service exports telemetry; that isn't a dependency between them

// Resolves ${VAR} and ${VAR:-default} against a .env map.
function expand(value, env) {
  let out = String(value);
  for (let i = 0; i < 5 && out.includes('${'); i++) {
    out = out.replace(/\$\{(\w+)(?::?-([^}]*))?\}/g, (_, k, d) => env[k] ?? d ?? '');
  }
  return out;
}

function hostOf(value) {
  const m = /^(?:(\w+):\/\/)?(?:[^@/]*@)?([\w.-]+)(?::\d+)?(?:\/.*)?$/.exec(value.trim());
  if (!m) return null;
  return { scheme: m[1]?.toLowerCase() ?? null, host: m[2].split('.')[0].toLowerCase() };
}

function readEnvFiles(files) {
  const env = {};
  for (const f of files.filter((x) => /(^|\/)\.env(\.|$)/.test(x.rel))) {
    for (const line of f.text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?(\w+)=(.*)$/.exec(line);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
    }
  }
  return env;
}

export function findWiring(files, unitNames) {
  const names = new Set(unitNames);
  const infra = new Set(); // other things the manifests deploy: flagd, a database, a broker
  const dotenv = readEnvFiles(files);
  const out = [];

  const consider = (owner, envVar, rawValue, file, line) => {
    if (TELEMETRY.test(envVar) || rawValue == null) return;
    const resolved = expand(rawValue, dotenv);
    const target = hostOf(resolved);
    if (!target || target.host === owner) return;
    const isUnit = names.has(target.host);
    if (!isUnit && !infra.has(target.host)) return;
    out.push({ owner, target: target.host, infra: !isUnit, envVar, scheme: target.scheme, file, line, snippet: `${envVar}=${resolved}` });
  };

  // Pass 1: parse every manifest and collect the names it deploys.
  const parsed = [];
  for (const f of files) {
    if (!/\.ya?ml$/.test(f.rel) || f.text.includes('{{')) continue;
    const lc = new LineCounter();
    let docs;
    try { docs = parseAllDocuments(f.text, { lineCounter: lc }); } catch { continue; }
    parsed.push({ f, lc, docs });
    for (const doc of docs) {
      const js = doc.toJS();
      if (!js || typeof js !== 'object') continue;
      if (['Deployment', 'StatefulSet', 'Service'].includes(js.kind) && js.metadata?.name) infra.add(String(js.metadata.name).toLowerCase());
      if (js.services && typeof js.services === 'object' && !js.kind) {
        for (const [key, svc] of Object.entries(js.services)) {
          infra.add(key.toLowerCase());
          if (svc?.container_name) infra.add(String(svc.container_name).toLowerCase());
        }
      }
    }
  }

  // Pass 2: env vars whose value names one of those.
  for (const { f, lc, docs } of parsed) {
    const lineOf = (node) => (node?.range ? lc.linePos(node.range[0]).line : 0);
    for (const doc of docs) {
      const js = doc.toJS();
      if (!js || typeof js !== 'object') continue;

      // Kubernetes Deployment
      if (js.kind === 'Deployment' && js.metadata?.name) {
        const owner = String(js.metadata.name).toLowerCase();
        const containers = doc.getIn(['spec', 'template', 'spec', 'containers']);
        for (const c of containers?.items ?? []) {
          for (const e of c.get('env')?.items ?? []) {
            consider(owner, String(e.get('name')), e.get('value'), f.rel, lineOf(e));
          }
        }
      }

      // Docker Compose
      if (js.services && typeof js.services === 'object' && !js.kind) {
        for (const [key, svc] of Object.entries(js.services)) {
          const node = doc.getIn(['services', key], true);
          const envNode = node?.get?.('environment', true);
          const owner = String(svc?.container_name ?? key).toLowerCase();
          if (!envNode) continue;
          if (envNode.items && envNode.items[0]?.key === undefined) {
            // list form: - NAME, - NAME=value
            for (const item of envNode.items) {
              const text = String(item.value ?? item);
              const eq = text.indexOf('=');
              const name = eq < 0 ? text : text.slice(0, eq);
              const raw = eq < 0 ? dotenv[name] : text.slice(eq + 1);
              consider(owner, name, raw, f.rel, lineOf(item));
            }
          } else {
            for (const pair of envNode.items ?? []) {
              consider(owner, String(pair.key.value ?? pair.key), pair.value?.value ?? pair.value, f.rel, lineOf(pair.key));
            }
          }
        }
      }
    }
  }
  return out;
}
