import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const installer = 'installerScript.test.mjs';
const excluded = ['nativeControlScripts.test.mjs']; // Already owned by the Native Control CI matrix.
const installerOnly = process.argv[2] === '--posix-installer';
const args = process.argv.slice(installerOnly ? 3 : 2);
const isWindows = process.platform === 'win32';
const installerMessage = 'The Bash installer requires POSIX permissions and process behavior; run npm run test:repo:installer on Linux/macOS.';

if (isWindows) {
  if (installerOnly) {
    console.error(installerMessage);
    process.exit(1);
  }
  console.error(`Not run on Windows: ${installerMessage} It remains required in Linux CI.`);
  excluded.push(installer);
}

// npm uses cmd.exe on Windows, which does not expand shell wildcard arguments.
const files = readdirSync(path.join(root, 'tests'), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mjs') &&
    !excluded.includes(entry.name) && (!installerOnly || entry.name === installer))
  .map((entry) => `tests/${entry.name}`)
  .sort();

if (files.length === 0) {
  console.error('No repository test files found');
  process.exitCode = 1;
} else {
  const require = createRequire(import.meta.url);
  const cli = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(
    process.execPath,
    [cli, 'run', ...files, '--testTimeout', '30000', ...excluded.flatMap((name) => ['--exclude', `tests/${name}`]), ...args],
    {
      cwd: root,
      env: { ...process.env, CPA_QWEN_PYTHON: process.env.CPA_QWEN_PYTHON || (isWindows ? 'python' : 'python3') },
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
    }
  );
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
}
