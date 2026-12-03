import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Run the actual workflow entry point with fixture inputs, not a parallel copy of its checks.
export function runNodeWorkflowStep(step, cwd, env) {
  if (step.shell !== 'node {0}') throw new Error(`Expected a Node workflow step: ${step.name}`);
  const directory = mkdtempSync(path.join(tmpdir(), 'cpamp workflow '));
  try {
    const script = path.join(directory, 'step.js');
    writeFileSync(script, step.run);
    const result = spawnSync(process.execPath, [script], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
    if (result.error) throw result.error;
    return result;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
