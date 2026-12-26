import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({
    cardexPresets: { wlw: { q: 'wlw', tags: ['omegaverse'] } },
    browseSaved: { cardexzip: { features: { excludeForks: true, hideOwned: true } } },
    cardexRestoreLast: false,
});
const requests = [];
const toasts = [];
globalThis.showToast = (message) => toasts.push(String(message));

// What cardex answers, per endpoint; a test may replace any of these.
const replies = {
    tags: () => ({ tags: [], next: null }),
    authors: () => ({ authors: [], next: null }),
    count: () => ({ total: 0, capped: false }),
    search: () => ({ items: [], has_more: false }),
};
// A held request waits until its release is called, to answer out of order.
const gates = [];
function hold(match) {
    let release;
    const promise = new Promise(r => { release = r; });
    gates.push({ match, promise });
    return release;
}
function answer(url) {
    if (url.includes('/search/count')) return replies.count(url);
    if (url.includes('/search/authors')) return replies.authors(url);
    if (url.includes('/tags')) return replies.tags(url);
    return replies.search(url);
}
globalThis.fetch = async (url) => {
    const u = String(url);
    requests.push(u);
    const at = gates.findIndex(g => g.match(u));
    if (at >= 0) await gates.splice(at, 1)[0].promise;
    const body = answer(u);
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};

await import('../modules/core-api.js');
const { listSearches, saveSearch } = await import('../modules/providers/saved-browse-state.js');
const { normalizeCardexState } = await import('../modules/providers/cardex/cardex-filters.js');
const { cardexSheetTiming } = await import('../modules/providers/cardex/cardex-sheet.js');
const { CARDEX_ID } = await import('../modules/providers/cardex/cardex-provider.js');
const cardexProvider = (await import('../modules/providers/cardex/cardex-provider.js')).default;
const view = (await import('../modules/providers/cardex/cardex-browse.js')).default;
// As provider-registry.js does at registration, with the real provider
view.provider = cardexProvider;
const store = { get: (k) => env.store.get(k), set: (k, v) => env.store.set(k, v) };
const tick = () => new Promise(r => setTimeout(r, 30));
cardexSheetTiming.lookupMs = 0;
cardexSheetTiming.countMs = 0;
cardexSheetTiming.namesMs = 0;

const searches = () => requests.filter(u => /\/api\/v1\/search(\?|$)/.test(u));
const lastSearch = () => searches().at(-1);
const fresh = () => normalizeCardexState({}).state;
const withUi = (state, ui = {}) => ({ ...state, _ui: ui });
const noUi = ({ _ui, ...state }) => state;
/** Every section, groups opened up, in screen order. */
const flat = (sections) => sections.flatMap(s => s.type === 'group' ? [s, ...flat(s.sections)] : [s]);

test('old presets appear in the Saved list and features apply before the first load', async () => {
    view.activate(env.fakeEl(), { domRecreated: true });
    await tick();
    assert.equal(CARDEX_ID, 'cardexzip');
    assert.deepEqual(listSearches(store, CARDEX_ID).map(e => e.name), ['wlw']);
    assert.equal(view.supportsSavedSearches, true);
    const st = view.getFilterState();
    assert.equal(st.excludeForks, true);
    assert.equal(st.hideOwned, true);
    assert.equal(searches().length, 1);
    assert.match(lastSearch(), /exclude_forks=true/);
    // the sheet's top area replaces the old Saved button
    assert.equal(view.renderSavedSearchesControl, undefined);
    assert.match(view.renderSheetTopArea(), /id="cardexzipSheetTop"/);
});

test('cardex is a filter sheet source', () => {
    assert.equal(view.supportsFilterSheet, true);
    const spec = view.getSheetSpec();
    assert.equal(spec.defaultLine, 'Newest added · all cards');
    assert.deepEqual(spec.sections(fresh()).map(s => s.type === 'group' ? `group:${s.title}` : s.type), [
        'search', 'segmented', 'group:Search in', 'select', 'tagPicker', 'authorPicker',
        'group:Filters', 'group:Cards', 'group:Character Library', 'saved',
    ]);
});

test('state round trip', () => {
    const x = { ...normalizeCardexState({ q: 'elf', sort: 'newest', tags: ['knight'], excludeForks: true }).state, hideOwned: true, hidePossible: false };
    assert.deepEqual(view.applyFilterState(x, { run: false }), []);
    assert.deepEqual(view.getFilterState(), x);
    assert.deepEqual(view.getFeatureKeys(), ['hideOwned', 'hidePossible', 'excludeForks']);
});

test('a v1 saved state loads, saying what it dropped', async () => {
    const dropped = view.applyFilterState({ q: 'wlw', tags: ['omegaverse'], author: 'Bob' }, { run: true });
    await tick();
    assert.deepEqual(dropped, ['author']);
    assert.match(lastSearch(), /[?&]q=wlw(&|$)/);
    assert.match(lastSearch(), /[?&]tags=omegaverse(&|$)/);
    assert.doesNotMatch(lastSearch(), /author/);
});

test('a v1 saved search tells what it dropped once per name', async () => {
    saveSearch(store, CARDEX_ID, 'old one', { q: 'elf', author: 'Bob' });
    toasts.length = 0;
    view.runSavedSearch('old one');
    view.runSavedSearch('old one');
    await tick();
    const told = toasts.filter(t => t.includes('old one') && /author/i.test(t));
    assert.equal(told.length, 1);
    assert.match(lastSearch(), /[?&]q=elf(&|$)/);
});

test('rememberLast keeps the v2 state, and a v1 last search still starts', async () => {
    view.applyFilterState({ ...fresh(), q: 'witch', authors: ['chub/abc'] }, { run: true });
    await tick();
    const last = env.store.get('cardexLastSearch');
    assert.deepEqual(last.authors, ['chub/abc']);
    assert.equal(last.q, 'witch');

    env.store.set('cardexRestoreLast', true);
    env.store.set('cardexLastSearch', { q: 'dragon', author: 'chub/xyz', tags: ['scaly'] });
    try {
        view.deactivate();
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        const st = view.getFilterState();
        assert.equal(st.q, 'dragon');
        assert.deepEqual(st.authors, ['chub/xyz']);
        assert.deepEqual(st.tags, ['scaly']);
    } finally {
        env.store.set('cardexRestoreLast', false);
    }
});

test('cardex hides short cards unless the default chip is removed', async () => {
    view.applyFilterState(fresh(), { run: true });
    await tick();
    assert.doesNotMatch(lastSearch(), /min_tokens/);
    const chip = view.getSheetSpec().chips(view.getFilterState()).find(c => c.label === 'Under 300 tokens hidden (default)');
    assert.ok(chip);
    view._removeChip(chip.id);
    await tick();
    assert.match(lastSearch(), /[?&]min_tokens=0(&|$)/);
});

test('a tag added in the sheet is searched once the sheet commits', async () => {
    view.applyFilterState(fresh(), { run: false });
    const spec = view.getSheetSpec();
    const next = spec.reduce(withUi(view.getFilterState()), { type: 'tag', op: 'plus', tag: 'elf' });
    view._applyFromTop(noUi(next));
    await tick();
    assert.match(lastSearch(), /[?&]tags=elf(&|$)/);
});

test('tag lookups: an older reply never replaces a newer one', async () => {
    const spec = view.getSheetSpec();
    replies.tags = (u) => ({ tags: [{ slug: u.includes('q=elf&') ? 'elf' : 'elder', label: 'x', card_count: 3 }], next: 'c2' });
    const releaseFirst = hold(u => u.includes('/tags?q=el&'));
    const releaseSecond = hold(u => u.includes('/tags?q=elf&'));
    spec.onLookup('tags', 'el');
    await tick();
    spec.onLookup('tags', 'elf');
    await tick();
    releaseSecond();
    await tick();
    releaseFirst();
    await tick();
    const st = withUi(fresh(), { text: { tags: 'elf' } });
    const lookups = spec.lookups(st);
    assert.deepEqual(lookups.tags.map(r => r.slug), ['elf']);
    assert.equal(lookups.tags[0].place, null);
    assert.equal(lookups.tagsMore, 'Load more matches');
});

test('tag lookups: Load more follows next and the box text drops a leading minus', async () => {
    const spec = view.getSheetSpec();
    replies.tags = (u) => u.includes('cursor=c2')
        ? { tags: [{ slug: 'elf-girl', card_count: 1 }], next: null }
        : { tags: [{ slug: 'elf', card_count: 3 }], next: 'c2' };
    requests.length = 0;
    spec.onLookup('tags', '-elf');
    await tick();
    assert.ok(requests.some(u => u.includes('/tags?q=elf&limit=50')));
    spec.onMore('tags');
    await tick();
    assert.ok(requests.some(u => u.includes('/tags?q=elf&limit=50&cursor=c2')));
    const lookups = spec.lookups(withUi(view.getFilterState()));
    assert.deepEqual(lookups.tags.map(r => r.slug), ['elf', 'elf-girl']);
    assert.equal(lookups.tagsMore, null);
});

test('Enter uses the tag an alias leads to, and the typed word otherwise', async () => {
    const spec = view.getSheetSpec();
    replies.tags = (u) => u.includes('q=sapphic&')
        ? { tags: [{ slug: 'wlw', label: 'wlw', card_count: 5, via_alias: true, matched_label: 'sapphic' }], next: null }
        : { tags: [], next: null };
    spec.onLookup('tags', 'sapphic');
    await tick();
    const base = withUi({ ...fresh() }, { text: { tags: 'sapphic' } });
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: 'sapphic' }).tags, ['wlw']);

    spec.onLookup('tags', '-sapphic');
    await tick();
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: '-sapphic' }).notTags, ['wlw']);

    // a lookup for another word does not count
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: 'sapph' }).tags, ['sapph']);
});

test('Enter on a compound word cardex only split into parts keeps the typed word (the real elfgirl reply)', async () => {
    const spec = view.getSheetSpec();
    // GET /api/v1/tags?q=elfgirl&limit=50, as cardex answered it: two "split" rows, each one half of the word
    const elfgirl = {
        q: 'elfgirl', page: 1, pages: 1, total: 2, next: null,
        tags: [
            { slug: 'girl', label: 'girl', card_count: 37569, via_alias: true, match_kind: 'split', matched_label: 'elfgirl' },
            { slug: '\uFE0F-elf', label: 'elf', card_count: 30310, via_alias: true, match_kind: 'split', matched_label: 'elfgirl' },
        ],
    };
    replies.tags = (u) => u.includes('q=elfgirl&') ? elfgirl : { tags: [], next: null };
    spec.onLookup('tags', 'elfgirl');
    await tick();
    const base = withUi(fresh(), { text: { tags: 'elfgirl' } });
    const next = spec.reduce(base, { type: 'enter', key: 'tags', value: 'elfgirl' });
    assert.deepEqual(next.tags, ['elfgirl'], 'not "girl", 32,561 cards where elfgirl has 39');
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: '-elfgirl' }).notTags, ['elfgirl']);
    view._applyFromTop(noUi(next));
    await tick();
    assert.match(lastSearch(), /[?&]tags=elfgirl(&|$)/);
});

test('author lookups: an older reply never replaces a newer one, and chosen authors keep their names', async () => {
    const spec = view.getSheetSpec();
    replies.authors = (u) => u.includes('q=ann&')
        ? { authors: [{ source: 'chub', handle: 'ann_b', display_name: 'Ann B', card_count: 9 }], next: null }
        : { authors: [{ source: 'janitorai', handle: 'an', display_name: 'An', card_count: 2 }], next: null };
    const releaseFirst = hold(u => u.includes('/search/authors?q=an&'));
    const releaseSecond = hold(u => u.includes('/search/authors?q=ann&'));
    spec.onLookup('authors', 'an');
    await tick();
    spec.onLookup('authors', 'ann');
    await tick();
    releaseSecond();
    await tick();
    releaseFirst();
    await tick();
    let rows = spec.lookups(withUi({ ...fresh(), authors: ['chub/ann_b'] })).authors;
    assert.deepEqual(rows, [{ id: 'chub/ann_b', name: 'Ann B', site: 'Chub', count: 9, on: true }]);

    // a chosen author no longer among the rows is listed first, under its known name
    spec.onLookup('authors', 'zzz');
    replies.authors = () => ({ authors: [], next: null });
    await tick();
    rows = spec.lookups(withUi({ ...fresh(), authors: ['chub/ann_b'] })).authors;
    assert.deepEqual(rows.map(r => [r.id, r.name, r.site, r.on]), [['chub/ann_b', 'Ann B', 'Chub', true]]);
});

test('countText answers from its cache, then from cardex when the state changes', async () => {
    const spec = view.getSheetSpec();
    let total = 1234;
    let capped = false;
    replies.count = () => ({ total, capped });
    const st = { ...fresh(), q: 'count me' };
    requests.length = 0;
    const first = spec.countText(st);
    assert.notEqual(typeof first, 'string');
    assert.equal(await first, '1,234');
    assert.equal(requests.filter(u => u.includes('/search/count')).length, 1);
    total = 9;
    assert.equal(spec.countText({ ...st }), '1,234');
    assert.equal(requests.filter(u => u.includes('/search/count')).length, 1);

    total = 100000;
    capped = true;
    assert.equal(await spec.countText({ ...st, q: 'count me too' }), '100,000+');
});

test('countText: an older count never lands over a newer one', async () => {
    const spec = view.getSheetSpec();
    replies.count = (u) => ({ total: u.includes('q=older') ? 1 : 2, capped: false });
    const releaseOld = hold(u => u.includes('/search/count') && u.includes('q=older'));
    const older = spec.countText({ ...fresh(), q: 'older' });
    await tick();
    const newer = spec.countText({ ...fresh(), q: 'newer' });
    assert.equal(await newer, '2');
    releaseOld();
    assert.equal(await older, ''); // superseded: settles at once, and the sheet ignores it
    await tick();
    assert.equal(spec.countText({ ...fresh(), q: 'newer' }), '2');
    assert.equal(spec.countText({ ...fresh(), q: 'older' }), '1');
});

test('the result line shows the count of the search that ran', async () => {
    const line = env.fakeEl();
    env.elements.set('cardexzipResultLine', line);
    try {
        replies.count = () => ({ total: 42, capped: false });
        view.applyFilterState({ ...fresh(), q: 'result line' }, { run: true });
        await tick();
        assert.equal(line.textContent, '42 cards');
    } finally {
        env.elements.delete('cardexzipResultLine');
    }
});

test('the result line follows the saved search through update, rename and delete', async () => {
    const line = env.fakeEl();
    env.elements.set('cardexzipResultLine', line);
    const undoToast = view._showUndoToast;
    view._showUndoToast = () => {};
    try {
        replies.count = () => ({ total: 42, capped: false });
        saveSearch(store, CARDEX_ID, 'line name', { ...fresh(), q: 'from line' });
        view._runSaved('line name');
        await tick();
        assert.equal(line.textContent, '42 cards · from “line name”');
        view.applyFilterState({ ...view.getFilterState(), q: 'from line, edited' }, { run: true });
        await tick();
        assert.equal(line.textContent, '42 cards'); // edited: no longer the saved search
        assert.equal(view._saveSearchAs('line name', true), 'saved'); // Update
        assert.equal(line.textContent, '42 cards · from “line name”');
        assert.equal(view._renameSaved('line name', 'line renamed'), true);
        assert.equal(line.textContent, '42 cards · from “line renamed”');
        view._deleteSaved('line renamed');
        assert.equal(line.textContent, '42 cards');
    } finally {
        view._showUndoToast = undoToast;
        env.elements.delete('cardexzipResultLine');
    }
});

test('filterByAuthor searches that source/handle', async () => {
    toasts.length = 0;
    view.filterByAuthor({ author: 'Bob B', authorSource: 'chub', authorHandle: 'bobb' });
    await tick();
    const st = view.getFilterState();
    assert.deepEqual(st.authors, ['chub/bobb']);
    assert.equal(st.authorMode, 'any');
    assert.match(lastSearch(), /[?&]author=chub\/bobb(&|$)/);
    assert.ok(toasts.includes('Showing cards by Bob B'));
    const rows = view.getSheetSpec().lookups(withUi(st)).authors;
    assert.equal(rows[0].name, 'Bob B');
    // the strip's chip names the author too, not the handle
    const chip = view.getSheetSpec().chips(st).find(c => c.id === 'author:chub/bobb');
    assert.equal(chip.label, 'By Bob B');
    assert.equal(view.getSheetSpec().chips({ ...st, authorMode: 'exclude' }).find(c => c.id === 'author:chub/bobb').label, 'Not by Bob B');
});

test('Sort and Search in grey out only for a semantic search with words', () => {
    const sections = flat(view.getSheetSpec().sections(fresh()));
    const sort = sections.find(s => s.type === 'select' && s.key === 'sort');
    const fields = sections.find(s => s.type === 'checkChips' && s.key === 'fields');
    const cases = [
        [{ mode: 'semantic', q: 'elf' }, true],
        [{ mode: 'semantic', q: '  ' }, false],
        [{ mode: 'fts', q: 'elf' }, false],
    ];
    for (const [patch, off] of cases) {
        const st = { ...fresh(), sort: 'popular', ...patch };
        assert.equal(!!sort.disabled(st), off, JSON.stringify(patch));
        assert.equal(!!fields.disabled(st), off, JSON.stringify(patch));
        assert.equal(sort.shown(st), off ? 'relevance' : 'popular');
    }
    assert.equal(sort.options.length, 10);
});

test('M2: the cover switch is not shown On for lorebooks, where cardex does not filter by cover', () => {
    const coverSwitch = (state) => flat(view.getSheetSpec().sections(state)).flatMap(s => s.items || []).find(i => i.key === 'hasCover');
    assert.ok(coverSwitch(fresh()));
    assert.ok(coverSwitch({ ...fresh(), kind: 'character' }));
    assert.equal(coverSwitch({ ...fresh(), kind: 'lorebook' }), undefined);
    const cards = view.getSheetSpec().sections({ ...fresh(), kind: 'lorebook' }).find(s => s.type === 'group' && s.title === 'Cards');
    assert.match(cards.note, /cover/i);
});

test('M2: with no "Search in" box checked the sheet says every field is searched', () => {
    const searchIn = (state) => view.getSheetSpec().sections(state).find(s => s.type === 'group' && s.title === 'Search in');
    assert.equal(searchIn(fresh()).note, undefined);
    assert.match(searchIn({ ...fresh(), fields: [] }).note, /all/i);
    assert.equal(searchIn({ ...fresh(), fields: [], mode: 'semantic', q: 'elf' }).note, 'Text only');
});

test('the sheet holds every filter, wired to the state', () => {
    const sections = flat(view.getSheetSpec().sections(fresh()));
    const tags = sections.find(s => s.type === 'tagPicker');
    assert.deepEqual([tags.inc, tags.exc, tags.groups], ['tags', 'notTags', 'anyTags']);
    const author = sections.find(s => s.type === 'authorPicker');
    assert.deepEqual([author.key, author.modeKey], ['authors', 'authorMode']);
    const src = sections.find(s => s.type === 'includeExclude');
    assert.deepEqual([src.key, src.notKey, src.collapsible, src.options.length], ['source', 'notSource', true, 18]);
    const chub = src.extra.find(x => x.key === 'chubVerified');
    assert.equal(chub.enabled({ ...fresh(), source: ['chub'] }), true);
    assert.equal(chub.enabled({ ...fresh(), source: ['chub', 'risuai'] }), false);
    const keys = sections.flatMap(s => s.items ? s.items.map(i => i.key) : [s.key]).filter(Boolean);
    for (const k of ['kind', 'nsfw', 'minTokens', 'maxTokens', 'added', 'created', 'excludeForks', 'hasCover',
        'deletedAll', 'deletedSome', 'hideOwned', 'hidePossible', 'restoreLast']) {
        assert.ok(keys.includes(k), k);
    }
});

test('Min and max tokens are number boxes; an emptied Min box is the cardex default again', async () => {
    const spec = view.getSheetSpec();
    const boxes = flat(spec.sections(fresh())).find(s => s.type === 'numbers');
    assert.deepEqual(boxes.items.map(i => [i.key, i.label, i.placeholder]),
        [['minTokens', 'Min tokens', '300'], ['maxTokens', 'Max tokens', 'any']]);
    let st = spec.reduce(withUi(fresh()), { type: 'set', key: 'minTokens', value: 0 });
    st = spec.reduce(st, { type: 'set', key: 'maxTokens', value: 2000 });
    view._applyFromTop(noUi(st));
    await tick();
    assert.match(lastSearch(), /[?&]min_tokens=0(&|$)/);
    assert.match(lastSearch(), /[?&]max_tokens=2000(&|$)/);
    st = spec.reduce(withUi(view.getFilterState()), { type: 'set', key: 'minTokens', value: null });
    st = spec.reduce(st, { type: 'set', key: 'maxTokens', value: null });
    assert.equal(spec.normalize(st).minTokens, 300);
    assert.equal(spec.normalize(st).maxTokens, null);
    assert.ok(spec.chips(st).some(c => c.label === 'Under 300 tokens hidden (default)'));
    view._applyFromTop(noUi(st));
    await tick();
    assert.doesNotMatch(lastSearch(), /tokens/);
});

test('"Come back to my last search" is the same setting, switched in the sheet', () => {
    const spec = view.getSheetSpec();
    env.store.set('cardexRestoreLast', false);
    const next = spec.reduce(withUi({ ...fresh(), restoreLast: false }), { type: 'toggle', key: 'restoreLast' });
    assert.equal(next.restoreLast, true);
    assert.equal(env.store.get('cardexRestoreLast'), true);
    // not a filter: it never changes the search
    assert.deepEqual(spec.normalize(next), spec.normalize(fresh()));
    env.store.set('cardexRestoreLast', false);
});

test('tag chips, or-with targets and saved summaries show cardex tag names, not slugs', async () => {
    const spec = view.getSheetSpec();
    const ELF = '\uFE0F-elf';
    replies.tags = (u) => u.includes('q=elf&')
        ? { tags: [{ slug: ELF, label: 'elf', card_count: 9 }, { slug: 'elf-girl', label: 'elf girl', card_count: 3 }], next: null }
        : { tags: [], next: null };
    spec.onLookup('tags', 'elf');
    await tick();
    const st = { ...fresh(), tags: [ELF, 'orc'], anyTags: [['elf-girl', '\uFE0F-dwarf']], notTags: ['\uFE0F-goblin'] };
    const lookups = spec.lookups(withUi(st, { text: { tags: 'elf' } }));
    assert.equal(lookups.tagLabel(ELF), 'elf');
    assert.equal(lookups.tagLabel('elf-girl'), 'elf girl');
    // a slug no lookup has named: without its leading U+FE0F and "-"
    assert.equal(lookups.tagLabel('\uFE0F-dwarf'), 'dwarf');
    const labels = spec.chips(st).filter(c => /^(tag|group|notTag):/.test(c.id)).map(c => c.label);
    assert.deepEqual(labels, ['+ elf', '+ orc', 'Any of elf girl or dwarf', '− goblin']);
    saveSearch(store, CARDEX_ID, 'named tags', st);
    const row = view._savedRows(spec).find(r => r.name === 'named tags');
    assert.match(row.summary, /^\+ elf · \+ orc · Any of elf girl or dwarf · − goblin/);
});

test('Enter on a word that is a listed tag\'s name adds that tag, so it cannot be added twice', async () => {
    const spec = view.getSheetSpec();
    const ELF = '\uFE0F-elf';
    replies.tags = (u) => u.includes('q=elf&')
        ? { tags: [{ slug: ELF, label: 'elf', card_count: 9 }], next: null }
        : { tags: [], next: null };
    spec.onLookup('tags', 'elf');
    await tick();
    const base = withUi(fresh(), { text: { tags: 'elf' } });
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: 'Elf' }).tags, [ELF]);
    assert.deepEqual(spec.reduce(base, { type: 'enter', key: 'tags', value: '-elf' }).notTags, [ELF]);
    // the row's + then Enter on the same word: still one tag
    const plussed = spec.reduce(base, { type: 'tag', op: 'plus', tag: ELF });
    assert.deepEqual(spec.reduce(plussed, { type: 'enter', key: 'tags', value: 'elf' }).tags, [ELF]);
});

test('Hide forks sits with the Character Library switches that stay as you leave them', () => {
    const groups = view.getSheetSpec().sections(fresh()).filter(s => s.type === 'group');
    const keysOf = (title) => flat(groups.find(g => g.title === title).sections).flatMap(s => (s.items || []).map(i => i.key));
    assert.ok(!keysOf('Cards').includes('excludeForks'));
    assert.deepEqual(keysOf('Character Library'), ['excludeForks', 'hideOwned', 'hidePossible', 'restoreLast']);
    assert.ok(view.getFeatureKeys().includes('excludeForks'));
});

const tagChipLabels = (chips) => chips.filter(c => /^(tag|group|notTag):/.test(c.id)).map(c => c.label);
// name lookups only (a most-used list a previous test left scheduled may land meanwhile)
const tagRequests = () => requests.filter(u => u.includes('/api/v1/tags?q='));

test('a restored search\'s tags get cardex\'s names, each asked once, and the names are kept in a setting', async () => {
    const spec = view.getSheetSpec();
    const WOOD = '\uFE0F-wood-elf';
    replies.tags = (u) => u.includes('q=wood%20elf&')
        ? { tags: [{ slug: 'wood', label: 'wood', card_count: 1 }, { slug: WOOD, label: 'Wood Elf', card_count: 7 }], next: null }
        : { tags: [{ slug: 'something-else', label: 'something else', card_count: 1 }], next: null };
    const refreshSheetTop = view.refreshSheetTop;
    let refreshed = 0;
    view.refreshSheetTop = function () { refreshed++; return refreshSheetTop.call(this); };
    try {
        saveSearch(store, CARDEX_ID, 'woodland', { ...fresh(), tags: [WOOD], notTags: ['never-named'] });
        env.store.set('cardexTagNames', []); // earlier tests' chosen tags were named in their lookups
        requests.length = 0;
        view.runSavedSearch('woodland');
        // the search itself does not wait for the names
        assert.equal(searches().length, 1);
        assert.match(view._sheetTopContent().strip, /\+ wood-elf/);
        refreshed = 0;
        await tick();
        assert.deepEqual(tagRequests().sort(), [
            'https://cardex.zip/api/v1/tags?q=never%20named&limit=50',
            'https://cardex.zip/api/v1/tags?q=wood%20elf&limit=50',
        ]);
        assert.ok(refreshed > 0, 'the strip and an open sheet are redrawn');
        assert.match(view._sheetTopContent().strip, /\+ Wood Elf/);
        assert.deepEqual(tagChipLabels(spec.chips(view.getFilterState())), ['+ Wood Elf', '− never-named']);
        assert.equal(spec.lookups(withUi(view.getFilterState())).tagLabel(WOOD), 'Wood Elf');
        // only the chosen slug's own row is kept, and a slug cardex did not list is not asked again
        assert.deepEqual(env.store.get('cardexTagNames'), [[WOOD, 'Wood Elf']]);
        await tick();
        assert.equal(tagRequests().length, 2);
    } finally {
        view.refreshSheetTop = refreshSheetTop;
    }
});

test('a tag named in the setting (an earlier session) shows that name without asking cardex', async () => {
    const spec = view.getSheetSpec();
    env.store.set('cardexTagNames', [['\uFE0F-sea-elf', 'Sea Elf']]);
    requests.length = 0;
    assert.deepEqual(tagChipLabels(spec.chips({ ...fresh(), anyTags: [['\uFE0F-sea-elf', 'merfolk-names-x']] })), ['Any of Sea Elf or merfolk-names-x']);
    await tick();
    assert.deepEqual(tagRequests(), ['https://cardex.zip/api/v1/tags?q=merfolk%20names%20x&limit=50']);
});

test('tag names: at most 3 asked at a time, and the setting keeps the newest 500', async () => {
    const spec = view.getSheetSpec();
    const slugs = ['cap-a', 'cap-b', 'cap-c', 'cap-d', 'cap-e'];
    replies.tags = (u) => {
        const slug = slugs.find(s => u.includes(`q=${s.replace('-', '%20')}&`));
        return { tags: slug ? [{ slug, label: slug.toUpperCase(), card_count: 1 }] : [], next: null };
    };
    env.store.set('cardexTagNames', Array.from({ length: 500 }, (_, i) => [`old-${i}`, `Old ${i}`]));
    const releases = slugs.map(s => hold(u => u.includes(`q=${s.replace('-', '%20')}&`)));
    requests.length = 0;
    spec.chips({ ...fresh(), tags: slugs });
    await tick();
    assert.equal(tagRequests().length, 3);
    releases[0]();
    await tick();
    assert.equal(tagRequests().length, 4);
    releases.slice(1).forEach(r => r());
    await tick();
    assert.equal(tagRequests().length, 5);
    const kept = env.store.get('cardexTagNames');
    assert.equal(kept.length, 500);
    assert.deepEqual(kept.slice(-5).map(([s]) => s).sort(), slugs);
    assert.deepEqual(kept[0], ['old-5', 'Old 5'], 'the oldest go first');
    assert.deepEqual(tagChipLabels(spec.chips({ ...fresh(), tags: slugs })), slugs.map(s => `+ ${s.toUpperCase()}`));
});

test('a tag row that is a chosen tag under another slug shows as chosen, and acts on the chosen slug', async () => {
    const spec = view.getSheetSpec();
    const ELF = '\uFE0F-elf';
    replies.tags = (u) => u.includes('q=elf&')
        ? { tags: [{ slug: ELF, label: 'elf', card_count: 24042 }], next: null }
        : { tags: [], next: null };
    spec.onLookup('tags', 'elf');
    await tick();
    const st = withUi({ ...fresh(), tags: ['elf'] }, { text: { tags: 'elf' } }); // typed + Enter before the lookup answered
    const [row] = spec.lookups(st).tags;
    assert.deepEqual([row.slug, row.place], ['elf', 'inc']);
    assert.deepEqual(spec.reduce(st, { type: 'tag', op: 'plus', tag: ELF }).tags, ['elf']);
});

test('opening the sheet from the phone search bar passes its focus wish on to the shared sheet', () => {
    const base = Object.getPrototypeOf(Object.getPrototypeOf(view));
    const real = base.openFilterSheet;
    const seen = [];
    base.openFilterSheet = function (opts) { seen.push(opts); };
    try {
        view.openFilterSheet({ focus: 'search' });
    } finally {
        base.openFilterSheet = real;
    }
    assert.deepEqual(seen, [{ focus: 'search' }]);
});
