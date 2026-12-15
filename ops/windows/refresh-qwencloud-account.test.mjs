import test from 'node:test';
import assert from 'node:assert/strict';
import { readTokenPlan, queryWithLogin } from './refresh-qwencloud-account.mjs';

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
  const team = { status: 'not_subscribed' };
  assert.equal(readTokenPlan({ team, individual: { status: 'unknown' } }).status, 'error');
  assert.equal(readTokenPlan({ team, individual: team }).status, 'no_plan');
  assert.deepEqual(readTokenPlan({ team, individual: { status: 'active' } }).windows, []);
});

test('only opens authorization when logged out or the subscription reports expired auth', async () => {
  let launches = 0;
  const authorize = async () => { launches++; return true; };
  const signedIn = async () => ({ authenticated: true });
  const query = async () => "ok";
  assert.equal(await queryWithLogin(signedIn, authorize, query), "ok");
  assert.equal(launches, 0);
  assert.equal(await queryWithLogin(async () => ({ authenticated: false }), authorize, query), "ok");
  assert.equal(launches, 1);
  const expired = async () => { throw { stderr: '{"error":{"code":"AUTH_REQUIRED"}}' }; };
  assert.equal(await queryWithLogin(expired, authorize, query), "ok");
  assert.equal(launches, 2);
  await assert.rejects(queryWithLogin(signedIn, authorize, expired));
  assert.equal(launches, 3);
  await assert.rejects(queryWithLogin(signedIn, authorize, async () => { throw new Error("offline"); }));
  assert.equal(launches, 3);
});
