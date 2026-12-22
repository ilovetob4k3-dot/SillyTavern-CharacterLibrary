import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv, recordingApi } from './helpers/browse-env.mjs';

const env = installBrowseEnv({ browseSaved: { saucepan: { features: { showLocked: true } } } });
await import('../modules/core-api.js');
const api = await import('../modules/providers/saucepan/saucepan-api.js');
const rec = recordingApi('/api/v1/search');
api.setApiRequest(rec.fn);
const { normalizeSaucepanState } = await import('../modules/providers/saucepan/saucepan-filter-state.js');
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
// As provider-registry.js does at registration
view.provider = { id: 'saucepan', name: 'Saucepan' };
const tick = () => new Promise(r => setTimeout(r, 30));

test('activate applies saved features before the first load', async () => {
    rec.calls.length = 0;
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    assert.equal(rec.calls.length, 1);
    assert.equal(rec.calls[0].open_definition_only, false);
    assert.equal(view.supportsSavedSearches, true);
});

test('state round trip', () => {
    const x = {
        sort: 'saucepan_popular', query: 'wlw', tags: ['omegaverse'], excludedTags: ['ntr'], fandoms: ['f1'],
        excludedFandoms: ['f2'], nsfw: true, hideExtreme: true, hideOwned: true, hidePossible: true,
        showLocked: true, customProvidersOnly: true,
    };
    view.applyFilterState(x, { run: false });
    assert.deepEqual(view.getFilterState(), normalizeSaucepanState(x).state);
    assert.deepEqual(view.getFeatureKeys(), ['hideOwned', 'hidePossible', 'showLocked', 'customProvidersOnly']);
});

test('run:true loads once and reports what was dropped', async () => {
    await tick();
    rec.calls.length = 0;
    const dropped = view.applyFilterState({ sort: 'gone', query: 'elf' }, { run: true });
    await tick();
    assert.deepEqual(dropped, ['sort']);
    assert.equal(rec.calls.length, 1);
    assert.equal(rec.calls[0].text_search, 'elf');
});
