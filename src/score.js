// Scores extracted edges against a hand-made truth file:
// { edges: [{ from, to, kind }] }  kind is "grpc" or "http".
export function score(result, truth) {
  const key = (e) => `${e.from}>${e.to}`;
  const found = new Map(result.edges.map((e) => [key(e), e]));
  const want = new Map(truth.edges.map((e) => [key(e), e]));
  const hit = [...want.keys()].filter((k) => found.has(k));
  const missing = [...want.keys()].filter((k) => !found.has(k));
  const extra = [...found.keys()].filter((k) => !want.has(k));
  const kindOk = hit.filter((k) => found.get(k).kind === want.get(k).kind || (want.get(k).kind === 'http' && found.get(k).kind === 'wiring'));
  const by = (kind) => {
    const w = truth.edges.filter((e) => e.kind === kind).map(key);
    return { found: w.filter((k) => found.has(k)).length, total: w.length };
  };
  return {
    recall: hit.length / want.size,
    precision: found.size ? hit.length / found.size : 0,
    found: hit.length, total: want.size, extra, missing,
    kindMatches: kindOk.length,
    grpc: by('grpc'), http: by('http'),
  };
}
