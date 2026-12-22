import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SAUCEPAN_SORTS, SAUCEPAN_SORT_OPTIONS, SAUCEPAN_DEFAULT_STATE, SAUCEPAN_FEATURE_KEYS, normalizeSaucepanState,
} from '../modules/providers/saucepan/saucepan-filter-state.js';

test('sorts come from the option list', () => {
    assert.deepEqual(SAUCEPAN_SORTS, SAUCEPAN_SORT_OPTIONS.map(o => o.value));
    assert.ok(SAUCEPAN_SORTS.includes('saucepan_new'));
    assert.deepEqual(SAUCEPAN_FEATURE_KEYS, ['hideOwned', 'hidePossible', 'showLocked', 'customProvidersOnly']);
});

test('defaults from nothing', () => {
    const r = normalizeSaucepanState(undefined);
    assert.deepEqual(r.state, SAUCEPAN_DEFAULT_STATE);
    assert.deepEqual(r.dropped, []);
});

test('normalize keeps known keys and reports unknown sort', () => {
    const r = normalizeSaucepanState({ sort: 'gone', tags: ['a', 'a', ''], showLocked: 1, extra: 5, query: '  hi ' });
    assert.equal(r.state.sort, 'saucepan_new');
    assert.deepEqual(r.state.tags, ['a']);
    assert.equal(r.state.showLocked, true);
    assert.equal(r.state.query, 'hi');
    assert.equal('extra' in r.state, false);
    assert.deepEqual(r.dropped, ['sort']);
});

test('round trip is stable', () => {
    const x = {
        sort: 'saucepan_popular', query: 'wlw', tags: ['omegaverse'], excludedTags: ['ntr'], fandoms: ['f1'],
        excludedFandoms: ['f2'], nsfw: true, hideExtreme: true, hideOwned: true, hidePossible: true,
        showLocked: true, customProvidersOnly: true,
    };
    const once = normalizeSaucepanState(x).state;
    assert.deepEqual(once, x);
    assert.deepEqual(normalizeSaucepanState(once).state, once);
});
