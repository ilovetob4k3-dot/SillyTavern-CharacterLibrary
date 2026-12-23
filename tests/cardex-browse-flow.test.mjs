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
    'cdxCharPopularity', 'cdxCharTokens', 'cdxCharDate', 'cdxCharTags', 'cdxCharVersions', 'cdxCharCharxNote', 'cdxCharOrigins', 'cdxCharClose',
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
    if (u === '/api/characters/import') { log.push('import'); return respond(200, { file_name: 'imported' }); }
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
    assert.deepEqual(log, ['download red-hood-fe7f2429', 'delete Red Hood.png', 'import']);
    assert.ok(toasts.some(x => x.type === 'success'), JSON.stringify(toasts));
    duplicates = [];
});
