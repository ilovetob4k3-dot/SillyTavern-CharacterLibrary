import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    BROWSE_SAVED_KEY, readFeatures, writeFeatures, listSearches, getSearch, saveSearch, deleteSearch,
    migrateCardexPresets,
} from '../modules/providers/saved-browse-state.js';

function fakeStore(init = {}) {
    const m = new Map(Object.entries(init));
    return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), map: m };
}

test('features round trip per provider', () => {
    const s = fakeStore();
    writeFeatures(s, 'saucepan', { showLocked: true });
    assert.deepEqual(readFeatures(s, 'saucepan'), { showLocked: true });
    assert.deepEqual(readFeatures(s, 'cardex'), {});
});

test('saveSearch rejects blank and trims to 60', () => {
    const s = fakeStore();
    assert.deepEqual(saveSearch(s, 'saucepan', '   ', {}), { ok: false, error: 'empty-name' });
    const long = 'x'.repeat(70);
    assert.equal(saveSearch(s, 'saucepan', long, {}).name, 'x'.repeat(60));
    assert.ok(getSearch(s, 'saucepan', 'x'.repeat(60)));
    assert.equal(saveSearch(s, 'saucepan', '  wlw  ', {}).name, 'wlw');
    assert.ok(getSearch(s, 'saucepan', 'wlw'));
});

test('saveSearch reports replace and keeps v1 shape', () => {
    const s = fakeStore();
    const now = new Date('2026-12-22T00:00:00Z');
    const state = { tags: ['a'] };
    assert.equal(saveSearch(s, 'saucepan', 'wlw', { tags: [] }, now).replaced, false);
    assert.equal(saveSearch(s, 'saucepan', 'wlw', state, now).replaced, true);
    assert.deepEqual(getSearch(s, 'saucepan', 'wlw'), { v: 1, savedAt: '2026-12-22T00:00:00.000Z', state });
});

test('list sorted, delete works', () => {
    const s = fakeStore();
    for (const n of ['b', 'A', 'a']) saveSearch(s, 'cardex', n, {});
    assert.deepEqual(listSearches(s, 'cardex').map(e => e.name), ['a', 'A', 'b'].sort((x, y) => x.localeCompare(y)));
    assert.equal(deleteSearch(s, 'cardex', 'nope'), false);
    assert.equal(deleteSearch(s, 'cardex', 'b'), true);
    assert.deepEqual(listSearches(s, 'cardex').map(e => e.name).includes('b'), false);
});

test('corrupt stored value is treated as empty', () => {
    for (const bad of ['oops', [], null, 5]) {
        const s = fakeStore({ [BROWSE_SAVED_KEY]: bad });
        assert.deepEqual(listSearches(s, 'saucepan'), []);
        assert.equal(saveSearch(s, 'saucepan', 'x', {}).ok, true);
    }
    const s = fakeStore({ [BROWSE_SAVED_KEY]: { saucepan: { searches: 'bad', features: [] } } });
    assert.deepEqual(listSearches(s, 'saucepan'), []);
    assert.deepEqual(readFeatures(s, 'saucepan'), {});
});

test('store values are never mutated in place', () => {
    const s = fakeStore();
    saveSearch(s, 'saucepan', 'a', {});
    const before = s.get(BROWSE_SAVED_KEY);
    saveSearch(s, 'saucepan', 'b', {});
    assert.notEqual(s.get(BROWSE_SAVED_KEY), before);
    assert.deepEqual(Object.keys(before.saucepan.searches), ['a']);
});

test('migrateCardexPresets is idempotent and never overwrites', () => {
    const presets = { x: { q: '1' }, y: { q: '2' } };
    const s = fakeStore({ cardexPresets: presets });
    saveSearch(s, 'cardexzip', 'y', { q: 'newer' });
    assert.equal(migrateCardexPresets(s), 1);
    assert.deepEqual(getSearch(s, 'cardexzip', 'x').state, { q: '1' });
    assert.deepEqual(getSearch(s, 'cardexzip', 'y').state, { q: 'newer' });
    assert.equal(migrateCardexPresets(s), 0);
    assert.deepEqual(s.get('cardexPresets'), { x: { q: '1' }, y: { q: '2' } });
});

test('a migrated preset that is deleted stays deleted', () => {
    const s = fakeStore({ cardexPresets: { x: { q: '1' } } });
    assert.equal(migrateCardexPresets(s), 1);
    assert.equal(deleteSearch(s, 'cardexzip', 'x'), true);
    assert.equal(migrateCardexPresets(s), 0);
    assert.equal(getSearch(s, 'cardexzip', 'x'), null);
});
