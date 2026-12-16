import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readTokenPlan, queryWithLogin, refreshAccount } from './refresh-qwencloud-account.mjs';

const team = { status: 'not_subscribed' };
const quota = { team, individual: { status: 'active', monthlyCredits: { usedPct: 40 } } };
const alice = { authenticated: true, user: { aliyunId: 'test-alice' } };
const bob = { authenticated: true, user: { aliyunId: 'test-bob' } };

async function cacheFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qwencloud-account-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = join(dir, 'qwencloud-account.json');
  const snapshot = join(dir, 'qwencloud-account-last-success.json');
  const read = async path => JSON.parse(await readFile(path, 'utf8'));
  return { cache, snapshot, read };
}

test('only returns account window readings, including zero and rounded percentages', () => {
  const result = readTokenPlan({
    individual: { status: 'active', monthlyCredits: { usedPct: 36.31190117, accountId: 'private' } },
    team: { status: 'active', fiveHourCredits: { usedCredits: 0, remainingCredits: 300 } }
  });
  assert.equal(result.status, 'success');
  assert.equal(result.windows[0].remaining, 63.69);
  assert.equal(result.windows[0].used, 36.31);
  assert.equal(result.windows[1].used, 0);
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('an unresolved subscription never indicates an absent plan or a full window', () => {
  assert.equal(readTokenPlan({ team, individual: { status: 'unknown' } }).status, 'error');
  assert.equal(readTokenPlan({ team, individual: team }).status, 'no_plan');
  assert.deepEqual(readTokenPlan({ team, individual: { status: 'active' } }).windows, []);
  assert.equal(readTokenPlan({ ...quota, team: { status: 'unavailable' } }).status, 'error');
});

test('only opens authorization when logged out or the subscription reports expired auth', async () => {
  let launches = 0;
  const authorize = async () => { launches++; return true; };
  const signedIn = async () => ({ authenticated: true });
  const query = async () => "ok";
  assert.equal(await queryWithLogin(signedIn, authorize, query), "ok");
  assert.equal(launches, 0);
  assert.equal(await queryWithLogin(async () => ({ authenticated: launches > 0 }), authorize, query), "ok");
  assert.equal(launches, 1);
  const expired = async () => { throw { stderr: '{"error":{"code":"AUTH_REQUIRED"}}' }; };
  const check = async () => launches < 2 ? expired() : signedIn();
  assert.equal(await queryWithLogin(check, authorize, query), "ok");
  assert.equal(launches, 2);
  await assert.rejects(queryWithLogin(signedIn, authorize, expired));
  assert.equal(launches, 3);
  await assert.rejects(queryWithLogin(signedIn, authorize, async () => { throw new Error("offline"); }));
  assert.equal(launches, 3);
});

test('migration preserves the previous observation while acquiring the first owned reading', async t => {
  const { cache, snapshot, read } = await cacheFixture(t);
  const legacy = {
    schemaVersion: 1, source: 'qianwen_cli', scope: 'account', status: 'success',
    observedAtMs: 123, windows: [{ edition: 'individual', name: 'Monthly', remaining: 54 }],
  };
  await writeFile(cache, JSON.stringify(legacy));
  let pending, previous;
  const result = await refreshAccount(cache, {
    check: async () => alice,
    query: async () => {
      pending = await read(cache);
      previous = await read(snapshot);
      return quota;
    },
  });
  assert.equal(result, 0);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.cacheGeneration, previous.cacheGeneration);
  assert.deepEqual(previous, legacy);
  const acquired = await read(cache);
  assert.equal(acquired.status, 'success');
  assert.equal(acquired.windows[0].remaining, 60);
  assert.ok(acquired.cacheGeneration);
  assert.deepEqual(await read(snapshot), acquired);
  assert.equal(JSON.stringify(acquired).includes('test-alice'), false);
});

test('silent errors and expired auth keep the same account snapshot', async t => {
  const { cache, snapshot, read } = await cacheFixture(t);
  const check = async () => alice;
  assert.equal(await refreshAccount(cache, { check, query: async () => quota }), 0);
  const previous = await read(snapshot);
  const result = await refreshAccount(cache, {
    check,
    query: async () => { throw new Error('offline'); },
  });
  assert.equal(result, 1);
  const failed = await read(cache);
  assert.equal(failed.status, 'error');
  assert.equal(failed.cacheGeneration, previous.cacheGeneration);
  assert.deepEqual(await read(snapshot), previous);
  let queried = false;
  assert.equal(await refreshAccount(cache, {
    check: async () => ({ authenticated: false }),
    query: async () => { queried = true; },
  }), 0);
  assert.equal(queried, false);
  assert.equal((await read(cache)).status, 'login_required');
  assert.deepEqual(await read(snapshot), previous);
});

test('an account switch invalidates the previous generation before the quota request finishes', async t => {
  const { cache, snapshot, read } = await cacheFixture(t);
  assert.equal(await refreshAccount(cache, { check: async () => alice, query: async () => quota }), 0);
  const previous = await read(snapshot);
  let pending;
  const result = await refreshAccount(cache, {
    check: async () => bob,
    query: async () => {
      pending = await read(cache);
      throw new Error('offline');
    },
  });
  assert.equal(result, 1);
  assert.equal(pending.status, 'pending');
  assert.notEqual(pending.cacheGeneration, previous.cacheGeneration);
  assert.equal((await read(cache)).cacheGeneration, pending.cacheGeneration);
  await assert.rejects(read(snapshot), { code: 'ENOENT' });
});

test('discard an observation if the account changes during acquisition', async t => {
  const { cache, snapshot, read } = await cacheFixture(t);
  const accounts = [alice, bob];
  const result = await refreshAccount(cache, {
    check: async () => accounts.shift(),
    query: async () => quota,
  });
  assert.equal(result, 1);
  assert.equal((await read(cache)).status, 'error');
  await assert.rejects(read(snapshot), { code: 'ENOENT' });
});

test('an authoritative absent plan clears the retained quota', async t => {
  const { cache, snapshot, read } = await cacheFixture(t);
  const check = async () => alice;
  assert.equal(await refreshAccount(cache, { check, query: async () => quota }), 0);
  assert.equal(await refreshAccount(cache, { check, query: async () => ({ individual: team, team }) }), 0);
  assert.equal((await read(cache)).status, 'no_plan');
  await assert.rejects(read(snapshot), { code: 'ENOENT' });
});

test('the Windows launcher gives a manual refresh priority over a running silent query', {
  skip: process.platform !== 'win32', timeout: 25_000,
}, async t => {
  const { cache, read } = await cacheFixture(t);
  const cli = join(cache, '..', 'fixture.mjs');
  const activity = join(cache, '..', 'activity.log');
  await writeFile(activity, '');
  await writeFile(cli, `
    import { appendFile, readFile } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    const activity = ${JSON.stringify(activity)};
    if (process.argv[2] === 'auth') {
      console.log(JSON.stringify(${JSON.stringify(alice)}));
    } else {
      const initial = !(await readFile(activity, 'utf8')).includes('started');
      await appendFile(activity, 'started\\n');
      if (initial) {
        await delay(12_000);
        await appendFile(activity, 'first query finished\\n');
      }
      console.log(JSON.stringify(${JSON.stringify(quota)}));
    }
  `);
  const run = promisify(execFile);
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const wrapper = fileURLToPath(new URL('./run-qwencloud-account.ps1', import.meta.url));
  const launcher = fileURLToPath(new URL('./refresh-qwencloud-account.mjs', import.meta.url));
  const start = mode => run(powershell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper,
    process.execPath, launcher, cli, cache, mode,
  ], { windowsHide: true, timeout: 20_000 });
  const silent = start('silent');
  const manual = (async () => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await readFile(activity, 'utf8')).includes('started')) return start('manual');
      await delay(50);
    }
    throw new Error('The silent query did not start.');
  })();
  await Promise.all([silent, manual]);
  assert.equal(await readFile(activity, 'utf8'), 'started\nstarted\n');
  assert.equal((await read(cache)).status, 'success');
});
