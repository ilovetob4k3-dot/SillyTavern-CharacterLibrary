import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({ disabledProviders: [] });
globalThis.CSS = { escape: (s) => String(s).replace(/"/g, '\\"') };

// A grid that keeps the cards the page inserts, so querySelector(All) and remove() behave.
function fakeGrid() {
    let cards = [];
    const mk = (id) => { const c = { dataset: { saucepanId: id }, remove() { cards = cards.filter(x => x !== c); } }; return c; };
    return {
        get cards() { return cards; },
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        set innerHTML(v) { if (!v) cards = []; }, get innerHTML() { return ''; },
        insertAdjacentHTML(_pos, html) { for (const m of String(html).matchAll(/data-saucepan-id="([^"]+)"/g)) cards.push(mk(m[1])); },
        querySelectorAll: (sel) => (sel === '[data-saucepan-id]' ? [...cards] : []),
        querySelector: (sel) => { const m = /data-saucepan-id="([^"]+)"/.exec(sel); return m ? cards.find(c => c.dataset.saucepanId === m[1]) || null : null; },
        addEventListener() {}, children: [], style: {}, dataset: {},
    };
}
const grid = fakeGrid();
env.elements.set('saucepanGrid', grid);

const hits = ['mine', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'c1'].map(id => ({ id, name: id, author_id: id === 'mine' ? 'me-id' : 'someone', tags: [], sus: false }));
const policy = { c1: 'custom_and_vetted' };
const companionCalls = [];
// core-api first: the provider modules have a circular import that resolves only in this order
await import('../modules/core-api.js');
const api = await import('../modules/providers/saucepan/saucepan-api.js');
api.setApiRequest(async (url) => {
    url = String(url);
    const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
    if (url.includes('/saucepan-me')) return ok({ id: 'me-id', handle: 'me' });
    if (url.includes('/api/v1/search')) return ok({ companions: hits, total_count: hits.length });
    const m = /\/api\/v2\/companions\/([^/?]+)/.exec(url);
    if (m) {
        companionCalls.push(m[1]);
        await new Promise(r => setTimeout(r, 40));
        return ok({ companion: { id: m[1], providers_profile: policy[m[1]] || 'vetted_only' } });
    }
    return ok({});
});
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
view.provider = { id: 'saucepan', name: 'Saucepan' };
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 20)); } return false; };

test('own companions stay visible with Custom providers allowed on', async () => {
    view.activate(env.fakeEl(), { domRecreated: true });
    view.applyFilterState({ customProvidersOnly: true, nsfw: true }, { run: true });
    assert.ok(await until(() => companionCalls.length >= 9 && grid.cards.length === 2), `grid: ${grid.cards.map(c => c.dataset.saucepanId)}`);
    assert.deepEqual(grid.cards.map(c => c.dataset.saucepanId).sort(), ['c1', 'mine']);
});

test('leaving the page stops pending lookups', async () => {
    localStorage.clear?.();
    companionCalls.length = 0;
    policy.c1 = 'custom_and_vetted';
    // fresh ids so nothing is cached
    hits.splice(0, hits.length, ...Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, name: `n${i}`, author_id: 'someone', tags: [] })));
    view.applyFilterState({ customProvidersOnly: true, nsfw: true, query: 'again' }, { run: true });
    assert.ok(await until(() => companionCalls.length >= 1));
    view.deactivate();
    const atLeave = companionCalls.length;
    await new Promise(r => setTimeout(r, 400));
    assert.ok(companionCalls.length <= atLeave + 4, `${companionCalls.length - atLeave} lookups started after leaving`);
});
