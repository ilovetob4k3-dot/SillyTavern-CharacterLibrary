// Saved for later: cards kept to come back to, without downloading them. One list for every source,
// newest first, in one setting. Pure: a store is { get(key), set(key, value) }.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SAVED_LATER_KEY, SAVED_LATER_MAX, listSaved, isSaved, saveCard, unsaveCard, removeSaved, restoreSaved,
    savedSources, sortSaved, slimPreview,
} from '../modules/providers/saved-later.js';

const memStore = () => {
    const m = new Map();
    return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), raw: m };
};
const card = (key, extra = {}) => ({ providerId: 'chub', providerName: 'Chub', key, name: `Card ${key}`, creator: 'ann', image: `https://x/${key}.png`, preview: { id: key }, ...extra });
const at = (s) => new Date(`2026-12-26T${s}Z`);

test('an empty store has nothing saved', () => {
    const store = memStore();
    assert.deepEqual(listSaved(store), []);
    assert.equal(isSaved(store, 'chub', 'a'), false);
});

test('saving a card keeps it first, with when it was saved; the same card twice stays one', () => {
    const store = memStore();
    saveCard(store, card('a'), at('10:00:00'));
    saveCard(store, card('b'), at('11:00:00'));
    const r = saveCard(store, card('a', { name: 'Renamed' }), at('12:00:00'));
    assert.equal(r.ok, true);
    const list = listSaved(store);
    assert.deepEqual(list.map(c => [c.id, c.name, c.savedAt]), [
        ['chub:b', 'Card b', '2026-12-26T11:00:00.000Z'],
        ['chub:a', 'Card a', '2026-12-26T10:00:00.000Z'],
    ], 'saving again changes nothing: it is already kept');
    assert.equal(isSaved(store, 'chub', 'a'), true);
    assert.ok(store.raw.has(SAVED_LATER_KEY));
});

test('the same key on two sources is two cards', () => {
    const store = memStore();
    saveCard(store, card('1'));
    saveCard(store, card('1', { providerId: 'janny', providerName: 'JannyAI' }));
    assert.deepEqual(listSaved(store).map(c => c.id).sort(), ['chub:1', 'janny:1']);
    assert.deepEqual(listSaved(store, { providerId: 'janny' }).map(c => c.id), ['janny:1']);
});

test('unsaving gives back what it took, so it can be put back', () => {
    const store = memStore();
    saveCard(store, card('a'), at('10:00:00'));
    saveCard(store, card('b'), at('11:00:00'));
    const gone = unsaveCard(store, 'chub', 'a');
    assert.equal(gone.id, 'chub:a');
    assert.equal(isSaved(store, 'chub', 'a'), false);
    restoreSaved(store, [gone]);
    assert.deepEqual(listSaved(store).map(c => c.id), ['chub:b', 'chub:a'], 'back where it was, by when it was saved');
    assert.equal(unsaveCard(store, 'chub', 'nope'), null);
});

test('removing several at once (the ones already in the library) and undoing it', () => {
    const store = memStore();
    for (const k of ['a', 'b', 'c']) saveCard(store, card(k), at(`1${k === 'a' ? 0 : k === 'b' ? 1 : 2}:00:00`));
    const gone = removeSaved(store, ['chub:a', 'chub:c', 'chub:zz']);
    assert.deepEqual(gone.map(c => c.id).sort(), ['chub:a', 'chub:c']);
    assert.deepEqual(listSaved(store).map(c => c.id), ['chub:b']);
    restoreSaved(store, gone);
    assert.deepEqual(listSaved(store).map(c => c.id), ['chub:c', 'chub:b', 'chub:a']);
});

test('putting back a card that was saved again meanwhile keeps one copy', () => {
    const store = memStore();
    saveCard(store, card('a'), at('10:00:00'));
    const gone = unsaveCard(store, 'chub', 'a');
    saveCard(store, card('a'), at('12:00:00'));
    restoreSaved(store, [gone]);
    assert.deepEqual(listSaved(store).map(c => [c.id, c.savedAt]), [['chub:a', '2026-12-26T12:00:00.000Z']]);
});

test('the list has a ceiling; past it nothing is dropped, the new card is refused', () => {
    const store = memStore();
    for (let i = 0; i < SAVED_LATER_MAX; i++) saveCard(store, card(String(i)));
    const r = saveCard(store, card('one-more'));
    assert.deepEqual(r, { ok: false, error: 'full' });
    assert.equal(listSaved(store).length, SAVED_LATER_MAX);
    assert.equal(isSaved(store, 'chub', '0'), true, 'the oldest is still there');
});

test('a card with no source or key is not saved', () => {
    const store = memStore();
    assert.deepEqual(saveCard(store, card('')), { ok: false, error: 'no-key' });
    assert.deepEqual(saveCard(store, { ...card('a'), providerId: '' }), { ok: false, error: 'no-key' });
});

test('broken storage reads as an empty list and bad entries are skipped', () => {
    const store = memStore();
    store.set(SAVED_LATER_KEY, 'junk');
    assert.deepEqual(listSaved(store), []);
    store.set(SAVED_LATER_KEY, { v: 1, items: [null, 5, { id: 'x' }, { ...card('a'), id: 'chub:a', savedAt: '2026-12-26T10:00:00.000Z' }] });
    assert.deepEqual(listSaved(store).map(c => c.id), ['chub:a']);
});

test('the sources tab row: each source with its count, by name', () => {
    const store = memStore();
    saveCard(store, card('a'));
    saveCard(store, card('b'));
    saveCard(store, card('1', { providerId: 'janny', providerName: 'JannyAI' }));
    assert.deepEqual(savedSources(listSaved(store)), [{ providerId: 'chub', name: 'Chub', count: 2 }, { providerId: 'janny', name: 'JannyAI', count: 1 }]);
});

test('sorting: newest saved, oldest saved, and by name', () => {
    const items = [
        { id: '1', name: 'beta', savedAt: '2026-12-26T10:00:00.000Z' },
        { id: '2', name: 'Alpha', savedAt: '2026-12-26T12:00:00.000Z' },
        { id: '3', name: 'gamma', savedAt: '2026-12-26T11:00:00.000Z' },
    ];
    assert.deepEqual(sortSaved(items, 'newest').map(c => c.id), ['2', '3', '1']);
    assert.deepEqual(sortSaved(items, 'oldest').map(c => c.id), ['1', '3', '2']);
    assert.deepEqual(sortSaved(items, 'name').map(c => c.id), ['2', '1', '3']);
    assert.deepEqual(items.map(c => c.id), ['1', '2', '3'], 'the list given is left as it was');
});

test('the preview kept with a card is a small plain copy: long text cut, long lists cut, deep parts and functions dropped', () => {
    const big = {
        id: 7, name: 'x', on: true, none: null,
        description: 'd'.repeat(5000),
        tags: Array.from({ length: 100 }, (_, i) => `t${i}`),
        nested: { a: { b: { c: { d: { e: 'too deep' } } } } },
        fn: () => 1,
        when: new Date('2026-12-26T00:00:00Z'),
    };
    const s = slimPreview(big);
    assert.equal(s.id, 7);
    assert.equal(s.on, true);
    assert.equal(s.none, null);
    assert.equal(s.description.length, 1000);
    assert.equal(s.tags.length, 40);
    assert.equal(s.fn, undefined);
    assert.equal(s.when, '2026-12-26T00:00:00.000Z');
    assert.deepEqual(s.nested, { a: { b: { c: {} } } });
    assert.ok(JSON.stringify(s).length < 2000);
    assert.equal(big.description.length, 5000, 'the original is untouched');
});
