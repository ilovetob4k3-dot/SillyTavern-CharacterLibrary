import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({
    cardexPresets: { wlw: { q: 'wlw', tags: ['omegaverse'] } },
    browseSaved: { cardex: { features: { excludeForks: true, hideOwned: true } } },
    cardexRestoreLast: false,
});
const requests = [];
globalThis.fetch = async (url) => {
    requests.push(String(url));
    return { ok: true, status: 200, json: async () => ({ results: [], items: [], total: 0 }), text: async () => '{}' };
};
await import('../modules/core-api.js');
const { listSearches } = await import('../modules/providers/saved-browse-state.js');
const { normalizeCardexSearch } = await import('../modules/providers/cardex/cardex-api.js');
const view = (await import('../modules/providers/cardex/cardex-browse.js')).default;
view.provider = { id: 'cardex', name: 'cardex' };
const store = { get: (k) => env.store.get(k), set: (k, v) => env.store.set(k, v) };
const tick = () => new Promise(r => setTimeout(r, 30));

test('old presets appear in the Saved list and features apply before the first load', async () => {
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    assert.deepEqual(listSearches(store, 'cardex').map(e => e.name), ['wlw']);
    assert.equal(view.supportsSavedSearches, true);
    const st = view.getFilterState();
    assert.equal(st.excludeForks, true);
    assert.equal(st.hideOwned, true);
    assert.equal(requests.length, 1);
});

test('state round trip', () => {
    const x = { ...normalizeCardexSearch({ q: 'elf', sort: 'newest', tags: ['knight'], excludeForks: true }), hideOwned: true, hidePossible: false };
    view.applyFilterState(x, { run: false });
    assert.deepEqual(view.getFilterState(), x);
    assert.deepEqual(view.getFeatureKeys(), ['hideOwned', 'hidePossible', 'excludeForks']);
});
