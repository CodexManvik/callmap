// Reads gRPC service definitions out of .proto text. Only what callmap needs:
// the package, each service, and its rpc names.
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// Text between the braces that open at `open`, matching nested braces
// (rpc bodies can contain `option (...) = { ... }`).
function block(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

export function parseProto(text) {
  const src = stripComments(text);
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(src)?.[1] ?? '';
  const services = [];
  for (const m of src.matchAll(/\bservice\s+(\w+)\s*\{/g)) {
    const body = block(src, m.index + m[0].length - 1);
    const rpcs = [...body.matchAll(/\brpc\s+(\w+)\s*\(/g)].map((r) => r[1]);
    services.push({ name: m[1], package: pkg, rpcs });
  }
  return services;
}
