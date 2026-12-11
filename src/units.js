import path from 'node:path';

// A deployable unit is a directory with a Dockerfile. Online Boutique's
// cartservice keeps its Dockerfile in src/cartservice/src, so a unit named
// "src" takes its parent's name and root.
export function findUnits(files) {
  const candidates = [];
  for (const f of files) {
    const base = path.posix.basename(f.rel);
    if (base !== 'Dockerfile' && !base.startsWith('Dockerfile.')) continue;
    let root = path.posix.dirname(f.rel);
    if (root === '.') continue;
    let name = path.posix.basename(root);
    if (name === 'src' && path.posix.dirname(root) !== '.') {
      root = path.posix.dirname(root);
      name = path.posix.basename(root);
    }
    candidates.push({ name: name.toLowerCase(), root });
  }
  // A Dockerfile inside another unit (a genproto build helper, say) is not a
  // unit of its own.
  const units = [];
  for (const c of candidates.sort((a, b) => a.root.length - b.root.length)) {
    if (!units.some((u) => c.root === u.root || c.root.startsWith(u.root + '/'))) units.push(c);
  }
  // Deepest root first, so each file lands in its most specific unit.
  return units.sort((a, b) => b.root.length - a.root.length);
}

export function unitOf(units, rel) {
  return units.find((u) => rel.startsWith(u.root + '/')) ?? null;
}
