// Turns callmap output into ServiceMap catalog entries and posts them.
// ServiceMap: https://github.com/CodexManvik/frigga_sde

const ASYNC = /(kafka|rabbit|nats|queue|pubsub|sqs|sns)/;
const DATASTORE = /(postgres|mysql|mongo|redis|valkey|cassandra|dynamo|memcache|db$)/;

const prettyName = (slug) => slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).padEnd(2, ' ');

export function toPayload(result, { team = 'unassigned', tier = 3, repoUrl } = {}) {
  // Infrastructure targets (flagd, a database) become services too, so the map shows what the app depends on.
  const used = new Set(result.edges.flatMap((e) => [e.from, e.to]));
  const services = [...used].sort().map((slug) => ({
    slug,
    name: prettyName(slug),
    tier,
    ownerTeam: team,
    lifecycle: 'production',
    tags: ['callmap'],
    description: `Found by callmap in ${result.root}.`,
    ...(repoUrl ? { repoUrl } : {}),
  }));
  const dependencies = result.edges.map((e) => ({
    from: e.from,
    to: e.to,
    type: ASYNC.test(e.to) ? 'async' : DATASTORE.test(e.to) ? 'datastore' : 'sync',
    critical: false,
  }));
  return { services, dependencies };
}

// Posts services then dependencies. 409 means it already exists or would
// create a cycle, so it is counted and skipped, never fatal.
export async function push(payload, { api, key }) {
  const headers = { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) };
  const tally = { created: 0, existing: 0, cycles: [], failed: [] };
  const post = async (path, body) => {
    const res = await fetch(`${api}/api${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (res.ok) return { ok: true };
    const err = (await res.json().catch(() => ({})))?.error ?? {};
    return { ok: false, status: res.status, code: err.code, message: err.message };
  };
  for (const s of payload.services) {
    const r = await post('/services', s);
    if (r.ok) tally.created++;
    else if (r.status === 409) tally.existing++;
    else tally.failed.push(`${s.slug}: ${r.code} ${r.message}`);
  }
  let edges = 0;
  for (const d of payload.dependencies) {
    const r = await post('/dependencies', d);
    if (r.ok) edges++;
    else if (r.code === 'CYCLE_DETECTED') tally.cycles.push(`${d.from} -> ${d.to}`);
    else if (r.status === 409) tally.existing++;
    else tally.failed.push(`${d.from} -> ${d.to}: ${r.code} ${r.message}`);
  }
  return { ...tally, edges };
}
