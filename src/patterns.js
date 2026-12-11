// Per-language patterns. Each returns service names as written in the code
// ("CartService"); extract.js keeps only names that exist in a .proto file.
// A pattern is [regex, which capture group holds the name].
// Scans the whole text, not line by line: registrations often wrap, as in
// server.addService(\n  pkg.PaymentService.service, ...).
const NON_CODE = /^\s*(?:import\b|using\b|#include\b|from\s+\S+\s+import\b|(?:\/\/|#|\*|\/\*))/;

function scan(text, patterns, { skipNonCode = false } = {}) {
  const hits = [];
  const rows = text.split(/\r?\n/);
  // Offsets of each line start, from the real newline positions, so CRLF
  // files give the same line numbers as LF files.
  const lineStarts = [0];
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lineStarts.push(at + 1);
  const lineAt = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo;
  };
  for (const [re, group] of patterns) {
    for (const m of text.matchAll(re)) {
      const i = lineAt(m.index);
      if (skipNonCode && NON_CODE.test(rows[i])) continue;
      hits.push({ service: m[group], line: i + 1, snippet: rows[i].trim() });
    }
  }
  return hits.sort((x, y) => x.line - y.line);
}

const SERVERS = {
  '.go': [[/Register(\w+)Server\s*\(/g, 1]],
  '.py': [
    [/add_(\w+)Servicer_to_server\s*\(/g, 1],
    [/class\s+\w+\s*\(\s*(?:[\w.]+\.)?(\w+)Servicer\s*\)/g, 1],
  ],
  '.js': [[/addService\s*\(\s*(?:[\w$.]+\.)?(\w+)\.service\b/g, 1]],
  '.java': [[/extends\s+(?:[\w.]+\.)?(\w+)Grpc\.(\w+)ImplBase/g, 2]],
  '.cs': [[/:\s*(?:[\w.]+\.)?(\w+)\.\1Base\b/g, 1]],
  '.cpp': [[/public\s+(?:[\w:]+::)?(\w+)::Service\b/g, 1]],
};

const CLIENTS = {
  '.go': [[/New(\w+)Client\s*\(/g, 1]],
  '.py': [[/(\w+)Stub\s*\(/g, 1]],
  '.js': [[/new\s+(?:[\w$.]+\.)?(\w+)\s*\(/g, 1]],
  '.java': [
    [/(\w+)Grpc\.new(?:Blocking|Future)?Stub\s*\(/g, 1],
    [/(\w+Service)(?:Blocking|Future)?Stub\b/g, 1],
  ],
  '.cs': [[/new\s+(?:[\w.]+\.)?(\w+)\.\1Client\s*\(/g, 1]],
};

// .ts, .mjs and .cjs share the JavaScript patterns; .kt shares Java's.
const ALIAS = { '.ts': '.js', '.tsx': '.js', '.mjs': '.js', '.cjs': '.js', '.kt': '.java', '.cc': '.cpp', '.h': '.cpp', '.hpp': '.cpp' };
const family = (ext) => ALIAS[ext] ?? ext;

export const findServers = (ext, text) => scan(text, SERVERS[family(ext)] ?? []);
export const findClients = (ext, text) => scan(text, CLIENTS[family(ext)] ?? [], { skipNonCode: true });

// Generated names carry a suffix the proto doesn't: CartServiceClient,
// ProductCatalogServiceBlockingStub. Try the name as written, then trimmed.
export function resolveServiceName(name, known) {
  for (const candidate of [name, name.replace(/(Blocking|Future)?(Stub|Client)$/, '')]) {
    if (known.has(candidate)) return candidate;
  }
  return null;
}
