import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Writes { 'rel/path': 'text' } into a fresh temp dir and returns it.
export function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'callmap-'));
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return dir;
}

export const keys = (result) => result.edges.map((e) => `${e.from}>${e.to}:${e.kind}`).sort();
