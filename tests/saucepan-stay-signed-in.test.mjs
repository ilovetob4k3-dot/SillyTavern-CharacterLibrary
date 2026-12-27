// "Stay signed in" on Saucepan: when Saucepan stops taking the kept token, CL signs in again with
// the handle and password it was allowed to keep, then repeats the request. Once, not in a loop.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv({});
await import('../modules/core-api.js');
const api = await import('../modules/providers/saucepan/saucepan-api.js');

let tokenGood = false;   // whether Saucepan takes the token cl-helper holds
let relogins = 0;
const seen = [];
api.setSaucepanTokenGetter(() => 'old-token');
api.setApiRequest(async (url) => {
    const u = String(url);
    seen.push(u);
    const answer = (status, data) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
    if (u.includes('saucepan-set-token')) return answer(200, { ok: true });
    if (u.includes('/api/v1/fandoms')) return tokenGood ? answer(200, [{ id: 1, name: 'A' }]) : answer(401, { error: 'expired' });
    return answer(404, {});
});
beforeEach(() => { tokenGood = false; relogins = 0; seen.length = 0; });

test('a refused token: one sign-in with the kept details, then the request again', async () => {
    api.setSaucepanRelogin(async () => { relogins++; tokenGood = true; return true; });
    const fandoms = await api.fetchSaucepanFandoms();
    assert.equal(relogins, 1);
    assert.ok(Array.isArray(fandoms) && fandoms.length === 1, 'the repeated request is the answer');
});

test('when the sign-in fails too, it is not tried again straight away', async () => {
    api.setSaucepanRelogin(async () => { relogins++; return false; });
    await api.fetchSaucepanFandoms().catch(() => {});
    await api.fetchSaucepanFandoms().catch(() => {});
    assert.equal(relogins, 1, 'a refused password is not retried on every request');
});

test('without kept details nothing else happens', async () => {
    api.setSaucepanRelogin(null);
    await api.fetchSaucepanFandoms().catch(() => {});
    assert.equal(seen.filter(u => u.includes('/api/v1/fandoms')).length, 2, 'the request, and once more after re-sending the token');
});
