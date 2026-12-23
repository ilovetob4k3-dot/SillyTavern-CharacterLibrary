// A saved Saucepan search with Creators (followed / not followed) set, run before Character
// Library knows who is signed in: the filter must survive the wait for the sign-in lookup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({});
const toasts = [];
globalThis.showToast = (m, t) => toasts.push([t, String(m)]);
await import('../modules/core-api.js');
const api = await import('../modules/providers/saucepan/saucepan-api.js');

const searches = []; // bodies POSTed to /api/v1/search
let meAnswer = null; // set per test: a promise for what /saucepan-me answers
api.setApiRequest(async (url, method = 'GET', body) => {
    const u = String(url);
    let data = {};
    let ok = true;
    if (u.includes('/api/v1/search')) { searches.push(body); data = { companions: [], total_count: 0 }; }
    else if (u.includes('saucepan-me')) { const r = await meAnswer; ok = r !== 'fail'; data = ok ? r : {}; }
    return { ok, status: ok ? 200 : 502, json: async () => data, text: async () => JSON.stringify(data) };
});
const { normalizeSaucepanState } = await import('../modules/providers/saucepan/saucepan-filter-state.js');
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
view.provider = { id: 'saucepan', name: 'Saucepan' };
const fresh = () => normalizeSaucepanState({}).state;
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }

test('signed out: a saved Creators filter is dropped once that is known, and the user is told', async () => {
    const me = deferred();
    meAnswer = me.promise;
    view.activate(env.fakeEl(), { domRecreated: true });
    searches.length = 0;
    view.applyFilterState({ ...fresh(), creators: 'not_following' }, { run: true });
    assert.equal(view.getFilterState().creators, 'not_following');
    me.resolve({}); // no session
    await tick();
    assert.equal(view.getFilterState().creators, 'all');
    assert.ok(searches.length >= 1 && !('creator_follow_filter' in searches.at(-1)));
    assert.ok(toasts.some(([t, m]) => t === 'warning' && /creators/i.test(m)), JSON.stringify(toasts));
    toasts.length = 0;
});

test('a failed sign-in lookup, then a saved Creators search: asked again, and the filter applies', async () => {
    meAnswer = Promise.resolve('fail');
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    searches.length = 0;
    const me = deferred();
    meAnswer = me.promise;
    const notApplied = view.applyFilterState({ ...fresh(), query: 'lighthouse', creators: 'following' }, { run: true });
    assert.deepEqual(notApplied, [], 'creators reported as not applied before sign-in is known');
    assert.equal(view.getFilterState().creators, 'following', 'the filter is kept while sign-in is unknown');
    await tick();
    assert.ok(!searches.some(b => !('creator_follow_filter' in b)), 'searched without the saved Creators filter');
    me.resolve({ id: 'u1', handle: 'me' });
    await tick();
    const last = searches.at(-1);
    assert.equal(last?.creator_follow_filter, 'following');
    assert.equal(last?.search ?? last?.query ?? 'lighthouse', 'lighthouse');
    assert.equal(view.getFilterState().creators, 'following');
    assert.ok(!toasts.some(([, m]) => /creators/i.test(m)), JSON.stringify(toasts));
});
