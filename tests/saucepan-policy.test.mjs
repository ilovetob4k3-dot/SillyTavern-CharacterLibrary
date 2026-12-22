import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowsCustomProviders, createPolicyLookup } from '../modules/providers/saucepan/saucepan-policy.js';

function memStore(init) { let v = init; return { get: () => v, set: (x) => { v = x; }, peek: () => v }; }

/** fetchProfile backed by a table, tracking concurrency; entries can be functions for custom behaviour. */
function fakeFetch(table, { delay = 5 } = {}) {
    const stats = { calls: [], inFlight: 0, maxInFlight: 0, maxAfter429: 0, seen429: false };
    const fn = async (id) => {
        stats.calls.push(id);
        stats.inFlight++;
        stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        if (stats.seen429) stats.maxAfter429 = Math.max(stats.maxAfter429, stats.inFlight);
        try {
            await new Promise(r => setTimeout(r, delay));
            const v = table[id];
            if (typeof v === 'function') return await v(stats);
            if (v instanceof Error) throw v;
            return v;
        } finally { stats.inFlight--; }
    };
    return { fn, stats };
}

const collect = () => { const got = {}; return { got, on: (id, a) => { got[id] = a; } }; };

test('only custom_and_vetted allows', () => {
    assert.equal(allowsCustomProviders('custom_and_vetted'), true);
    for (const p of ['vetted_only', 'internal_only', '', undefined]) assert.equal(allowsCustomProviders(p), false);
});

test('answers and caches', async () => {
    const f = fakeFetch({ a: 'custom_and_vetted', b: 'vetted_only' });
    const L = createPolicyLookup({ fetchProfile: f.fn, store: memStore() });
    const c = collect();
    await L.check(['a', 'b'], c.on).done;
    assert.deepEqual(c.got, { a: 'yes', b: 'no' });
    assert.equal(L.known('a'), 'yes');
    assert.equal(L.known('b'), 'no');
    await L.check(['a', 'b'], () => {}).done;
    assert.equal(f.stats.calls.length, 2);
});

test('failed lookup leaves card unknown', async () => {
    const f = fakeFetch({ a: new Error('boom') });
    const L = createPolicyLookup({ fetchProfile: f.fn, store: memStore() });
    const c = collect();
    await L.check(['a'], c.on).done;
    assert.deepEqual(c.got, { a: 'unknown' });
    assert.equal(L.known('a'), undefined);
});

test('429 slows to 2', async () => {
    const sleeps = [];
    let tripped = false;
    const ids = Array.from({ length: 10 }, (_, i) => `i${i}`);
    const table = Object.fromEntries(ids.map(id => [id, 'vetted_only']));
    table.i0 = (stats) => {
        if (!tripped) { tripped = true; stats.seen429 = true; const e = new Error('rate'); e.status = 429; throw e; }
        return 'custom_and_vetted';
    };
    const f = fakeFetch(table);
    const L = createPolicyLookup({ fetchProfile: f.fn, store: memStore(), sleep: async (ms) => { sleeps.push(ms); } });
    const c = collect();
    await L.check(ids, c.on).done;
    assert.deepEqual(sleeps, [5000]);
    assert.equal(c.got.i0, 'yes');
    assert.equal(Object.keys(c.got).length, 10);
    // Lookups already running when the 429 arrived may still finish; new ones start at most 2 at a time.
    assert.ok(f.stats.calls.slice(5).length > 0);
    assert.ok(f.stats.maxAfter429 <= 4);
});

test('never more than 2 started after a 429', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `j${i}`);
    const table = Object.fromEntries(ids.map(id => [id, 'vetted_only']));
    let tripped = false;
    table.j0 = () => { if (!tripped) { tripped = true; const e = new Error('rate'); e.status = 429; throw e; } return 'vetted_only'; };
    let inFlightAfter = 0, maxAfter = 0, after = false;
    const fetchProfile = async (id) => {
        if (after) { inFlightAfter++; maxAfter = Math.max(maxAfter, inFlightAfter); }
        try { await new Promise(r => setTimeout(r, 5)); const v = table[id]; return typeof v === 'function' ? v() : v; }
        finally { if (after) inFlightAfter--; }
    };
    const L = createPolicyLookup({ fetchProfile, store: memStore(), sleep: async () => { after = true; await new Promise(r => setTimeout(r, 20)); } });
    await L.check(ids, () => {}).done;
    assert.ok(maxAfter <= 2, `max in flight after 429 was ${maxAfter}`);
});

test('cancel stops pending lookups', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `k${i}`);
    const f = fakeFetch(Object.fromEntries(ids.map(id => [id, 'vetted_only'])), { delay: 10 });
    const L = createPolicyLookup({ fetchProfile: f.fn, store: memStore() });
    let afterCancel = 0, cancelled = false;
    const job = L.check(ids, () => { if (cancelled) afterCancel++; else { cancelled = true; job.cancel(); } });
    await job.done;
    assert.equal(afterCancel, 0);
    assert.ok(f.stats.calls.length < 10);
});

test('concurrency 4', async () => {
    const ids = Array.from({ length: 16 }, (_, i) => `c${i}`);
    const f = fakeFetch(Object.fromEntries(ids.map(id => [id, 'vetted_only'])));
    await createPolicyLookup({ fetchProfile: f.fn, store: memStore() }).check(ids, () => {}).done;
    assert.equal(f.stats.maxInFlight, 4);
});

test('expired and capped', async () => {
    let t = 1_000_000;
    const store = memStore();
    const f = fakeFetch({ a: 'vetted_only', b: 'vetted_only', c: 'vetted_only', d: 'vetted_only' });
    const L = createPolicyLookup({ fetchProfile: f.fn, store, now: () => t, max: 3 });
    await L.check(['a'], () => {}).done;
    t += 8 * 24 * 3600 * 1000;
    assert.equal(L.known('a'), undefined);
    await L.check(['a'], () => {}).done;
    assert.equal(f.stats.calls.filter(x => x === 'a').length, 2);
    for (const id of ['b', 'c', 'd']) { t += 1000; await L.check([id], () => {}).done; }
    assert.deepEqual(Object.keys(store.peek()).sort(), ['b', 'c', 'd']);
    // A fresh lookup over the same store still knows what was persisted.
    const L2 = createPolicyLookup({ fetchProfile: f.fn, store, now: () => t, max: 3 });
    assert.equal(L2.known('d'), 'no');
});

import { filterPolicyHits, isOwnHit } from '../modules/providers/saucepan/saucepan-policy.js';

test('own companions are recognised by the normalized creator_id', () => {
    assert.equal(isOwnHit({ creator_id: 'u1' }, { id: 'u1' }), true);
    assert.equal(isOwnHit({ author_id: 'u1' }, { id: 'u1' }), true);
    assert.equal(isOwnHit({ creator_id: '' }, { id: '' }), false);
    assert.equal(isOwnHit({ creator_id: 'u2' }, { id: 'u1' }), false);
});

test('nothing is hidden until we know who the user is; then own companions always pass', () => {
    const hits = [{ id: 'a', creator_id: 'me' }, { id: 'b', creator_id: 'x' }, { id: 'c', creator_id: 'x' }];
    const known = (id) => ({ a: 'no', b: 'no', c: 'yes' })[id];
    assert.deepEqual(filterPolicyHits(hits, { known, me: undefined }).map(h => h.id), ['a', 'b', 'c']);
    assert.deepEqual(filterPolicyHits(hits, { known, me: { id: 'me' } }).map(h => h.id), ['a', 'c']);
    assert.deepEqual(filterPolicyHits(hits, { known, me: null }).map(h => h.id), ['c']);
});

test('a failed lookup is not retried for a while', async () => {
    let t = 0;
    const f = fakeFetch({ a: new Error('boom') });
    const L = createPolicyLookup({ fetchProfile: f.fn, store: memStore(), now: () => t });
    const c = collect();
    await L.check(['a'], c.on).done;
    await L.check(['a'], c.on).done;
    assert.equal(f.stats.calls.length, 1);
    assert.equal(L.pending(['a']).length, 0);
    t += 6 * 60 * 1000;
    assert.deepEqual(L.pending(['a']), ['a']);
});

test('the cache is written once per check, not once per answer', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `w${i}`);
    let writes = 0;
    const store = { get: () => null, set: () => { writes++; } };
    const f = fakeFetch(Object.fromEntries(ids.map(id => [id, 'vetted_only'])));
    await createPolicyLookup({ fetchProfile: f.fn, store }).check(ids, () => {}).done;
    assert.equal(writes, 1);
});
