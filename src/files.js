import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'vendor', 'build', 'bin', 'obj', 'dist', 'target',
  '__pycache__', '.venv', 'venv', '.gradle', '.idea', '.vscode',
]);
const TEXT_EXT = new Set([
  '.go', '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.java', '.kt', '.cs', '.cpp', '.cc', '.h', '.hpp', '.proto',
  '.yaml', '.yml', '.json', '.sh', '.gradle', '.csproj', '.rs', '.rb', '.php', '.scala',
  '.tmpl', '.conf', '.toml', '.properties', '.ex', '.exs',
]);
const MAX_BYTES = 1_000_000;

const toPosix = (p) => p.split(path.sep).join('/');

// Every text file under root: { rel, text }. Skips build output and big files.
export function walk(root) {
  const out = [];
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) visit(full);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        const isDockerfile = e.name === 'Dockerfile' || e.name.startsWith('Dockerfile.');
        const isEnvFile = e.name === '.env' || e.name.startsWith('.env.');
        if (!TEXT_EXT.has(ext) && !isDockerfile && !isEnvFile) continue;
        if (fs.statSync(full).size > MAX_BYTES) continue;
        out.push({ rel: toPosix(path.relative(root, full)), text: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  visit(root);
  return out;
}
