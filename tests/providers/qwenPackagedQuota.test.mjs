// fork-requirement: CPAMP-08
// Opt-in: CPA_QWEN_CANONICAL_SOURCE (pinned clean checkout) and
// CPA_COMPATIBLE_CORE_SOURCE (local compatible SDK source) must both be set.
// This runs one offline fixture in the packaged provider, not the canonical copy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { createProviderGoContext, repoRoot, verifyQwenSnapshot } from '../../bin/release/run-provider-go.mjs';

const provider = 'providers/qwen';
const pkg = 'cpa-credential-qwen/internal/plugin';
const node = 'TestManagementQuotaUsageSuccessAndSelectedHostIndex';

const runGo = (command, args, { cwd, env }) => execFileSync(command, args, {
  cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});

test('runs the pinned Qwen selected-host quota test in the packaged provider', () => {
  verifyQwenSnapshot();
  const context = createProviderGoContext({ run: runGo });
  try {
    const flags = context.forModule(provider);
    const output = runGo('go', ['test', ...flags, '-json', '-count=1', '-timeout=60s', '-run', `^${node}$`, './internal/plugin'], {
      cwd: path.join(repoRoot, provider), env: context.env,
    });
    const actions = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
      .filter(event => event.Package === pkg && event.Test === node && event.Action !== 'output')
      .map(event => event.Action);
    assert.deepEqual(actions, ['run', 'pass'], `${pkg}::${node} must actually run and pass\n${output}`);
    console.log(`Go PASS: ${provider} (${pkg}::${node})`);
  } finally {
    context.cleanup();
  }
});
