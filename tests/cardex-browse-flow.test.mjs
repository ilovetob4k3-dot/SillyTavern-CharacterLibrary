// The cardex browse view driven as a user drives it: a grid and a preview that keep their markup,
// the real provider behind the Import button, and fetch answering as cardex does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({ cardexRestoreLast: false });

// ── A DOM that keeps what is written into it ──
function classes() {
    const set = new Set();
    return {
        add: (...c) => c.forEach(x => set.add(x)), remove: (...c) => c.forEach(x => set.delete(x)),
        toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
        contains: (c) => set.has(c),
    };
}
function makeEl(id) {
    let html = '';
    const listeners = {};
    return {
        id, listeners, classList: classes(), style: {}, dataset: {}, textContent: '', value: '', disabled: false, href: '', src: '',
        get innerHTML() { return html; }, set innerHTML(v) { html = String(v); },
        insertAdjacentHTML(_, h) { html += h; },
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, removeEventListener() {},
        querySelector(sel) { return sel === '.browse-card' && /class="browse-card[ "]/.test(html) ? {} : null; },
        querySelectorAll() { return []; }, setAttribute() {}, getAttribute() { return null; }, appendChild() {},
    };
}
const IDS = [
    'cdxGrid', 'cdxLoadMore', 'cdxLoadMoreBtn', 'cdxNotice', 'cdxSearchInput', 'cdxClearSearchBtn', 'cardexzipResultLine',
    'cdxCharModal', 'cdxImportBtn', 'cdxCharAvatar', 'cdxCharName', 'cdxCharCreator', 'cdxCharCreatorSource', 'cdxOpenInBrowserBtn',
    'cdxCharPopularity', 'cdxCharTokens', 'cdxCharDate', 'cdxCharTags', 'cdxCharVersions', 'cdxCharCharxNote', 'cdxCharOrigins', 'cdxCharClose', 'cdxRefreshBtn',
];
for (const id of IDS) env.elements.set(id, makeEl(id));
const $ = (id) => env.elements.get(id);
const fire = (id, type = 'click', evt = {}) => Promise.all(($(id).listeners[type] || []).map(fn => fn({ preventDefault() {}, stopPropagation() {}, ...evt })));

globalThis.CSS = { escape: (s) => String(s) };
globalThis.onElement = (id, type, fn) => { const e = document.getElementById(id); if (!e) return false; e.addEventListener(type, fn); return true; };
globalThis.renderSkeletonGrid = (grid) => { grid.innerHTML = '<div class="cl-skeleton-card"></div>'; };
const overlays = [];
globalThis.registerOverlay = (cfg) => overlays.push(cfg);
const toasts = [];
globalThis.showToast = (message, type) => toasts.push({ message: String(message), type });

// What the library does around an import, recorded in order
const log = [];
let duplicates = [];
let duplicateChoice = 'skip';
let duplicateChecks = 0;
globalThis.checkCharacterForDuplicatesAsync = async () => { duplicateChecks++; return duplicates; };
globalThis.showPreImportDuplicateWarning = async () => ({ choice: duplicateChoice });
globalThis.deleteCharacter = async (c) => { log.push(`delete ${c.avatar}`); return true; };
globalThis.fetchAndAddCharacter = async (avatar) => ({ avatar, name: 'x', data: { extensions: {} } });

// ── cardex ──
const API = 'https://cardex.zip/api/v1';
const PNG = (() => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, 64);
    new DataView(b.buffer).setUint32(20, 64);
    return b.buffer;
})();
const detailOf = (slug, { kind = 'character', name = slug } = {}) => ({
    card: { slug, kind, tags: [] }, top: { name: { value: name } }, creator: { name: 'maker', source: 'chub' },
    definition: { description: 'd', first_mes: 'hi' },
    files: [{ current: true, kind: 'png_card', downloads: { json: `/api/v1/download/${slug}?mode=json`, mirrored: `/api/v1/download/${slug}?mode=mirrored` } }],
    origins: [{ source: 'chub', source_label: 'Chub', path: `/chub/characters/maker/${slug}`, api_path: `/api/v1/origins/chub/maker/${slug}`, versions: [] }],
    main_origin: { source: 'chub', path: `/chub/characters/maker/${slug}` },
});
const cardOf = (name) => ({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: 'd', first_mes: 'hi', tags: [], extensions: {} } });

let importFailsOnce = false;
const requests = [];
const replies = {
    search: () => ({ items: [], has_more: false }),
    count: () => ({ total: 0, capped: false }),
    card: (slug) => detailOf(slug),
    download: (slug) => ({ status: 200, body: cardOf(slug) }),
};
const gates = [];
function hold(match) {
    let release;
    gates.push({ match, promise: new Promise(r => { release = r; }) });
    return () => release();
}
function respond(status, body, bytes) {
    const text = bytes ? '' : JSON.stringify(body ?? {});
    return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text, arrayBuffer: async () => bytes };
}
globalThis.fetch = async (url) => {
    const u = String(url);
    requests.push(u);
    const at = gates.findIndex(g => g.match(u));
    if (at >= 0) await gates.splice(at, 1)[0].promise;
    if (u === '/api/characters/import') {
        log.push('import');
        if (importFailsOnce) { importFailsOnce = false; return respond(500, { error: 'disk full' }); }
        return respond(200, { file_name: 'imported' });
    }
    if (u.startsWith('/characters/')) { log.push(`copy ${decodeURIComponent(u.slice(12))}`); return respond(200, null, PNG); }
    if (u.startsWith(`${API}/search/count`)) return respond(200, replies.count(u));
    if (u.startsWith(`${API}/search`)) return respond(200, replies.search(u));
    if (u.startsWith(`${API}/tags`) || u.startsWith(`${API}/search/authors`)) return respond(200, { tags: [], authors: [], next: null });
    const card = /\/cards\/([^/?]+)$/.exec(u);
    if (card) return respond(200, replies.card(decodeURIComponent(card[1])));
    const dl = /\/download\/([^?]+)\?mode=(\w+)/.exec(u);
    if (dl && dl[2] === 'json') { log.push(`download ${dl[1]}`); const r = replies.download(dl[1]); return respond(r.status, r.body); }
    if (dl) return respond(200, null, PNG);
    return respond(404, { error: 'not_found' });
};

await import('../modules/core-api.js');
const registry = await import('../modules/providers/provider-registry.js');
const provider = (await import('../modules/providers/cardex/cardex-provider.js')).default;
const { normalizeCardexState } = await import('../modules/providers/cardex/cardex-filters.js');
const { cardexSheetTiming } = await import('../modules/providers/cardex/cardex-sheet.js');
registry.registerProvider(provider);
await provider.init({ embedCharacterDataInPng: (png) => new Uint8Array(png), getSetting: () => undefined, showToast: () => {} });
const view = provider.browseView;
view.provider = provider;
cardexSheetTiming.countMs = 0;
cardexSheetTiming.lookupMs = 0;
cardexSheetTiming.namesMs = 0;

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
const fresh = () => normalizeCardexState({}).state;
const painted = () => [...$('cdxGrid').innerHTML.matchAll(/data-cdx-slug="([^"]+)"/g)].map(m => m[1]);
const searches = () => requests.filter(u => /\/api\/v1\/search\?/.test(u) || u === `${API}/search`);
const pageOf = (u) => Number((/[?&]page=(\d+)/.exec(u) || [0, 1])[1]);
const item = (slug, over = {}) => ({ slug, name: slug, tags: [], creator: { name: 'maker', source: 'chub', handle: 'maker' }, ...over });

view.activate(env.fakeEl(), { domRecreated: true });
await tick();

// ── I2: Import on a lorebook, and Replace ──

async function importFromPreview(row) {
    window.openCardexCharPreview(row);
    await tick();
    await fire('cdxImportBtn');
    await tick(700); // finishBrowseImport's own pauses
}

// Replaces some of cardex's answers for one test
function answering(t, patch) {
    const before = { ...replies };
    Object.assign(replies, patch);
    t.after(() => Object.assign(replies, before));
}

test('I2: a lorebook is refused before the duplicate check, so Replace cannot delete anything', async (t) => {
    log.length = 0;
    toasts.length = 0;
    duplicateChecks = 0;
    duplicates = [{ char: { avatar: 'Eldoria.png', name: 'Eldoria' } }];
    duplicateChoice = 'replace';
    answering(t, { card: (slug) => detailOf(slug, { kind: 'lorebook', name: 'Eldoria' }) });
    const row = { slug: 'eldoria-world-abc123', name: 'Eldoria', author: 'maker', kind: 'lorebook', tags: [] };
    window.openCardexCharPreview(row);
    await tick();
    assert.match($('cdxImportBtn').innerHTML, /lorebook/i, 'the button says it cannot import a lorebook');
    await fire('cdxImportBtn');
    await tick();
    assert.deepEqual(log, []);
    assert.equal(duplicateChecks, 0);
    assert.ok(toasts.some(x => /lorebook/i.test(x.message)), JSON.stringify(toasts));
});

test('I2: Replace keeps the old character when the new card cannot be downloaded', async (t) => {
    log.length = 0;
    toasts.length = 0;
    duplicates = [{ char: { avatar: 'Red Hood.png', name: 'Red Hood' } }];
    duplicateChoice = 'replace';
    answering(t, { download: () => ({ status: 500, body: { error: 'boom' } }) });
    await importFromPreview({ slug: 'red-hood-fe7f2429', name: 'Red Hood', author: 'maker', kind: 'character', tags: [] });
    assert.deepEqual(log, ['download red-hood-fe7f2429']);
    assert.ok(toasts.some(x => x.type === 'error' && /Import failed/.test(x.message)), JSON.stringify(toasts));
});

test('I2: Replace deletes the old character only once the new card is in hand, then imports it', async () => {
    log.length = 0;
    toasts.length = 0;
    duplicates = [{ char: { avatar: 'Red Hood.png', name: 'Red Hood' } }];
    duplicateChoice = 'replace';
    await importFromPreview({ slug: 'red-hood-fe7f2429', name: 'Red Hood', author: 'maker', kind: 'character', tags: [] });
    assert.deepEqual(log, ['download red-hood-fe7f2429', 'copy Red Hood.png', 'delete Red Hood.png', 'import']);
    assert.ok(toasts.some(x => x.type === 'success'), JSON.stringify(toasts));
    duplicates = [];
});

test('Replace whose write SillyTavern refuses puts the old character back as it was', async () => {
    log.length = 0;
    toasts.length = 0;
    duplicates = [{ char: { avatar: 'Red Hood.png', name: 'Red Hood' } }];
    duplicateChoice = 'replace';
    importFailsOnce = true;
    await importFromPreview({ slug: 'red-hood-fe7f2429', name: 'Red Hood', author: 'maker', kind: 'character', tags: [] });
    assert.deepEqual(log, ['download red-hood-fe7f2429', 'copy Red Hood.png', 'delete Red Hood.png', 'import', 'import']);
    assert.ok(toasts.some(x => x.type === 'error' && /put back/.test(x.message)), JSON.stringify(toasts));
    duplicates = [];
});

// ── I4 and M10: what the grid shows after leaving the Online view mid-load, and across pages ──

let excludeTags = [];
globalThis.getProviderExcludeTags = () => excludeTags;

/** cardex's pages for each search word: pages[q][page] is a list of slugs, has_more while a next page exists. */
function paging(pages) {
    return (u) => {
        const q = decodeURIComponent((/[?&]q=([^&]*)/.exec(u) || [0, ''])[1]);
        const list = pages[q] || pages[''] || [];
        const page = pageOf(u);
        const slugs = list[page - 1] || [];
        return { items: slugs.map(s => item(s, { tags: s.startsWith('x-') ? ['gore'] : [] })), has_more: page < list.length };
    };
}
const run = async (patch) => {
    view.applyFilterState({ ...fresh(), ...patch }, { run: true });
    await tick();
};
const leaveAndComeBack = async (between = async () => {}) => {
    view.deactivate();
    await between();
    view.activate(env.fakeEl(), { domRecreated: false });
    await tick();
};
const page = (prefix, n = 24) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

test('I4: a new search cut off by leaving the Online view is not shown with the previous search\'s cards', async (t) => {
    answering(t, { search: paging({ first: [['first-0', 'first-1', 'first-2']], dragon: [['dragon-0', 'dragon-1', 'dragon-2']] }) });
    await run({ q: 'first' });
    assert.deepEqual(painted(), ['first-0', 'first-1', 'first-2']);

    const release = hold(u => u.includes('q=dragon'));
    view.applyFilterState({ ...fresh(), q: 'dragon' }, { run: true }); // the user searches "dragon"
    await tick();
    await leaveAndComeBack(async () => { release(); await tick(); }); // Library, then back, while cardex answers
    assert.equal(view.getFilterState().q, 'dragon');
    assert.deepEqual(painted(), ['dragon-0', 'dragon-1', 'dragon-2']);
});

test('I4: a Load more cut off by leaving the Online view does not skip its page', async (t) => {
    answering(t, { search: paging({ '': [page('p1'), page('p2'), page('p3'), page('p4')] }) });
    await run({});
    requests.length = 0;
    const release = hold(u => /\/api\/v1\/search\?/.test(u) && pageOf(u) === 2);
    view.loadMore();
    await tick();
    await leaveAndComeBack(async () => { release(); await tick(); });
    view.loadMore();
    await tick();
    assert.deepEqual(searches().map(pageOf), [2, 2], 'page 2 is asked again, not page 3');
    const shown = painted();
    assert.equal(shown.length, 48);
    assert.ok(shown.includes('p2-0') && shown.includes('p2-23'));
    view.loadMore();
    await tick();
    assert.deepEqual(searches().map(pageOf), [2, 2, 3]);
});

test('I4: leaving and coming back after a finished search repaints it without asking cardex again', async (t) => {
    answering(t, { search: paging({ calm: [['calm-0', 'calm-1']] }) });
    await run({ q: 'calm' });
    requests.length = 0;
    $('cdxGrid').innerHTML = '';
    await leaveAndComeBack();
    assert.deepEqual(painted(), ['calm-0', 'calm-1']);
    assert.deepEqual(searches(), []);
});

test('I4: coming back while the search is still on its way lets it land, without asking twice', async (t) => {
    answering(t, { search: paging({ slow: [['slow-0', 'slow-1']] }) });
    await run({ q: 'calm' });
    requests.length = 0;
    const release = hold(u => u.includes('q=slow'));
    view.applyFilterState({ ...fresh(), q: 'slow' }, { run: true });
    await tick();
    await leaveAndComeBack(); // back before cardex answers
    release();
    await tick();
    assert.deepEqual(painted(), ['slow-0', 'slow-1']);
    assert.equal(searches().length, 1);
});

test('I4: Load more while a new search is still on its way asks nothing more', async (t) => {
    answering(t, { search: paging({ busy: [page('busy1'), page('busy2')] }) });
    await run({ q: 'calm' });
    requests.length = 0;
    const release = hold(u => u.includes('q=busy'));
    view.applyFilterState({ ...fresh(), q: 'busy' }, { run: true });
    await tick();
    view.loadMore(); // the scroll reaches the bottom of the old rows meanwhile
    release();
    await tick();
    assert.deepEqual(searches().map(pageOf), [1]);
    assert.equal(painted().length, 24);
});

test('M10: rows from consecutive pages of one top-up are shown once each', async (t) => {
    // Settings > Online exclude "gore": page 1 keeps 4 cards, so pages 2 and 3 top it up. A card
    // ingested meanwhile shifts the newest list by one: page 2 starts with page 1's last card.
    excludeTags = ['gore'];
    t.after(() => { excludeTags = []; });
    const p1 = [...page('x-a', 20), 'k-0', 'k-1', 'k-2', 'k-3'];
    const p2 = ['k-3', ...page('x-b', 19), 'k-4', 'k-5', 'k-6', 'k-7'];
    const p3 = ['k-7', ...page('x-c', 15), ...page('k-8', 8)];
    const p4 = ['k-8-7', ...page('x-d', 10), ...page('k-9', 13)];
    const p5 = [...page('k-9', 13).slice(-1), ...page('k-10', 23)];
    answering(t, { search: paging({ '': [p1, p2, p3, p4, p5] }) });
    await run({});
    const first = painted();
    assert.equal(new Set(first).size, first.length, `first load: ${first.join(' ')}`);
    assert.deepEqual(first.slice(0, 8), ['k-0', 'k-1', 'k-2', 'k-3', 'k-4', 'k-5', 'k-6', 'k-7']);
    view.loadMore();
    await tick();
    const all = painted();
    assert.equal(new Set(all).size, all.length, `after Load more: ${all.join(' ')}`);
});

// ── M3: coming back to the last search says what it lost ──

test('M3: a last search that lost parts on the way back says so, once', async (t) => {
    env.store.set('cardexRestoreLast', true);
    t.after(() => env.store.set('cardexRestoreLast', false));
    // left by an older version: a plain-name author, which cardex can no longer be asked for
    env.store.set('cardexLastSearch', { q: 'dragon', author: 'Bob', tags: ['scaly'] });
    toasts.length = 0;
    view.deactivate();
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    assert.equal(view.getFilterState().q, 'dragon');
    const told = toasts.filter(x => /last cardex search/i.test(x.message));
    assert.equal(told.length, 1, JSON.stringify(toasts));
    assert.match(told[0].message, /author/);
    assert.equal(told[0].type, 'warning');

    // the next session starts from the search as it now is, and has nothing more to say
    toasts.length = 0;
    view.deactivate();
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    assert.deepEqual(toasts.filter(x => /last cardex search/i.test(x.message)), []);
    assert.equal(view.getFilterState().q, 'dragon');
    assert.deepEqual(view.getFilterState().tags, ['scaly']);
});

// ── M8: an author name without a cardex account still answers a tap ──

/** A tap on a card's author name, with the attributes the grid wrote on it. */
async function tapAuthorOnCard(slug) {
    const html = $('cdxGrid').innerHTML;
    const at = html.indexOf(`data-cdx-slug="${slug}"`);
    const chunk = html.slice(at, html.indexOf('browse-card-footer', at));
    const id = /class="browse-card-creator-link"[^>]*data-author-id="([^"]+)"/.exec(chunk)?.[1];
    assert.match(chunk, /class="browse-card-creator-link"/, 'the card shows its author');
    const card = { dataset: { cdxSlug: slug } };
    const link = { dataset: id ? { authorId: id } : {}, closest: (sel) => sel === '.browse-card' ? card : null };
    const target = { closest: (sel) => sel === '.browse-card-creator-link' ? link : sel === '.browse-card' ? card : null };
    await Promise.all($('cdxGrid').listeners.click.map(fn => fn({ target, stopPropagation() {} })));
}

test('M8: tapping an author name cardex gave no handle for opens the card rather than nothing', async (t) => {
    answering(t, { search: () => ({ items: [item('nameless-1', { creator: { name: 'Someone', source: 'chub' } })], has_more: false }) });
    await run({ q: 'nameless' });
    $('cdxCharModal').classList.add('hidden');
    $('cdxCharName').textContent = '';
    const before = view.getFilterState();
    await tapAuthorOnCard('nameless-1');
    await tick();
    assert.equal($('cdxCharModal').classList.contains('hidden'), false, 'the preview opens');
    assert.equal($('cdxCharName').textContent, 'nameless-1');
    assert.deepEqual(view.getFilterState(), before, 'no author filter was set');

    // in the preview, the name says why it lists nothing
    toasts.length = 0;
    await fire('cdxCharCreator');
    assert.ok(toasts.some(x => /Someone/.test(x.message) && /account|handle/i.test(x.message)), JSON.stringify(toasts));
    assert.equal($('cdxCharModal').classList.contains('hidden'), false);
});

test('M8: an author name with a handle still filters by that author', async (t) => {
    answering(t, { search: (u) => ({ items: [item('named-1', { creator: { name: 'Maker', source: 'chub', handle: 'maker' } })], has_more: false }) });
    await run({ q: 'named' });
    await tapAuthorOnCard('named-1');
    await tick();
    assert.deepEqual(view.getFilterState().authors, ['chub/maker']);
});

// ── The preview is one of CL's overlays, as every other source's is ──

test('the card preview is registered with CL\'s overlays, so Back and Escape close it', async () => {
    const reg = overlays.filter(o => o.id === 'cdxCharModal');
    assert.equal(reg.length, 1, JSON.stringify(overlays.map(o => o.id)));
    assert.equal(reg[0].tier, 7, 'the tier the other sources\' previews use');
    assert.equal(reg[0].visible, undefined, 'a .modal-overlay is open while it is not .hidden');
    window.openCardexCharPreview({ slug: 'overlay-1', name: 'Overlay', author: 'maker', kind: 'character', tags: [] });
    await tick();
    assert.equal($('cdxCharModal').classList.contains('hidden'), false);
    reg[0].close($('cdxCharModal'));
    assert.equal($('cdxCharModal').classList.contains('hidden'), true);
});

// ── M1: the result line and the grid say what they can show ──

const lineText = () => $('cardexzipResultLine').textContent;

test('M1: a count past what cardex pages through says how many can be browsed', async (t) => {
    answering(t, { count: () => ({ total: 73909, capped: false, pages: 417, timed_out: false }), search: () => ({ items: [item('a-1')], has_more: true }) });
    await run({ q: 'm1-browsable' });
    await tick();
    assert.equal(lineText(), '73,909 cards · the first 10,008 can be browsed');
});

test('M1: a count cardex stopped early reads as at least that many', async (t) => {
    answering(t, { count: () => ({ total: 1234, capped: false, pages: 52, timed_out: true }), search: () => ({ items: [item('a-1')], has_more: true }) });
    await run({ q: 'm1-timed-out' });
    await tick();
    assert.equal(lineText(), '1,234+ cards');
});

test("M1: with CL's own filters on, the line says the count is cardex's and some are hidden here", async (t) => {
    excludeTags = ['gore'];
    t.after(() => { excludeTags = []; });
    answering(t, { count: () => ({ total: 500, capped: false, pages: 21, timed_out: false }), search: () => ({ items: [item('a-1')], has_more: false }) });
    await run({ q: 'm1-hidden' });
    await tick();
    assert.equal(lineText(), '500 cards on cardex · your filters hide some here');
});

test("M1: when CL's filters hide every card loaded so far, the grid says so and Load more still looks further", async (t) => {
    excludeTags = ['gore'];
    const scrolling = view.isInfiniteScrollEnabled;
    view.isInfiniteScrollEnabled = () => false;   // the Load more button (infinite scroll loads by itself)
    t.after(() => { excludeTags = []; view.isInfiniteScrollEnabled = scrolling; });
    answering(t, {
        count: () => ({ total: 100, capped: false, pages: 5, timed_out: false }),
        search: paging({ '': [page('x-a'), page('x-b'), page('x-c'), ['k-1', 'k-2']] }),
    });
    await run({ q: 'm1-all-hidden' });
    assert.deepEqual(painted(), []);
    assert.match($('cdxGrid').innerHTML, /hidden by your excluded tags/);
    assert.doesNotMatch($('cdxGrid').innerHTML, /No matches on cardex/);
    assert.equal($('cdxLoadMore').style.display, 'flex');
    view.loadMore();
    await tick();
    assert.deepEqual(painted(), ['k-1', 'k-2']);
});

test('M1: Refresh asks cardex for the count again', async (t) => {
    let total = 10;
    answering(t, { count: () => ({ total, capped: false, pages: 100, timed_out: false }), search: () => ({ items: [item('a-1')], has_more: false }) });
    await run({ q: 'm1-refresh' });
    await tick();
    assert.equal(lineText(), '10 cards');
    total = 20;   // cardex took in more cards meanwhile
    await fire('cdxRefreshBtn');
    await tick();
    assert.equal(lineText(), '20 cards');
});

test('M7: a preview opened without the creator account (from the library) filters by it once the card page names it', async (t) => {
    answering(t, {
        card: (slug) => ({ ...detailOf(slug), creator: { kind: 'account', name: 'Maker Name', source: 'chub', path: '/u/chub/maker' } }),
        search: () => ({ items: [], has_more: false }),
    });
    window.openCardexCharPreview({ slug: 'lib-card-1', name: 'Lib card', author: 'Maker Name' });
    await tick();
    assert.equal($('cdxCharCreator').classList.contains('cdx-creator-off'), false, 'the creator is not tappable');
    requests.length = 0;
    await fire('cdxCharCreator');
    await tick();
    assert.ok(searches().some(u => u.includes('author=chub/maker')), searches().join(' '));
});

test('a Replace that wrote the new card never puts the old one back, even if a later step fails', async (t) => {
    log.length = 0;
    toasts.length = 0;
    duplicates = [{ char: { avatar: 'Red Hood.png', name: 'Red Hood' } }];
    duplicateChoice = 'replace';
    const was = globalThis.fetchAndAddCharacter;
    globalThis.fetchAndAddCharacter = async () => { throw new Error('library refresh failed'); };
    t.after(() => { globalThis.fetchAndAddCharacter = was; duplicates = []; });
    await importFromPreview({ slug: 'red-hood-fe7f2429', name: 'Red Hood', author: 'maker', kind: 'character', tags: [] });
    assert.equal(log.filter(l => l === 'import').length, 1, `the old card went back next to the new one: ${log.join(', ')}`);
});
