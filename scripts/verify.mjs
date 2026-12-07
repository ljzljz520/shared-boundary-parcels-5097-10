import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const testFiles = [
  'tests/geometry.test.mjs',
  'tests/regression.test.mjs',
  'tests/ui-entry.test.mjs',
  'tests/paper-template.test.mjs'
].map((file) => join(root, file));

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
  cwd: root,
  stdio: 'inherit'
});

process.exit(result.status ?? 1);
