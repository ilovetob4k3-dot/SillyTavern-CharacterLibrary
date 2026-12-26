import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv({ browseSaved: { saucepan: { features: { showLocked: true } } } });
await import('../modules/core-api.js');
const api = await import('../modules/providers/saucepan/saucepan-api.js');

// What Saucepan (through cl-helper) answers, per path; a test may replace any of these.
const replies = {
    search: () => ({ companions: [], total_count: 0 }),
    me: () => ({}),
    fandoms: () => [],
};
const rec = { calls: [] }; // the bodies POSTed to /api/v1/search
let fandomAsks = 0; // GET /api/v1/fandoms
api.setApiRequest(async (url, method = 'GET', body) => {
    const u = String(url);
    let data = {};
    if (u.includes('/api/v1/search')) { rec.calls.push(body); data = replies.search(body); }
    else if (u.includes('saucepan-me')) data = replies.me();
    else if (u.includes('/api/v1/fandoms')) { fandomAsks++; data = replies.fandoms(); }
    else if (/\/api\/v2\/users\/[^/]+\/companions/.test(u)) { rec.creatorAsks = (rec.creatorAsks || 0) + 1; data = replies.creator ? replies.creator() : { companions: [] }; }
    return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) };
});

const { normalizeSaucepanState, SAUCEPAN_SORTS } = await import('../modules/providers/saucepan/saucepan-filter-state.js');
const { SAUCEPAN_TAG_LIST } = await import('../modules/providers/saucepan/saucepan-tag-list.js');
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
// As provider-registry.js does at registration
view.provider = { id: 'saucepan', name: 'Saucepan' };
const tick = () => new Promise(r => setTimeout(r, 30));
const fresh = () => normalizeSaucepanState({}).state;
const withUi = (state, ui = {}) => ({ ...state, _ui: ui });
/** Every section, groups opened up, in screen order. */
const flat = (sections) => sections.flatMap(s => s.type === 'group' ? [s, ...flat(s.sections)] : [s]);
/** The view's part of opening the sheet (the shared FilterSheet needs a real DOM). */
function openSheet() {
    const base = Object.getPrototypeOf(Object.getPrototypeOf(view));
    const { openFilterSheet } = base;
    base.openFilterSheet = () => {};
    try { view.openFilterSheet(); } finally { base.openFilterSheet = openFilterSheet; }
}
const sectionKeys = (sections) => flat(sections).flatMap(s => s.items ? s.items.map(i => i.key) : [s.key]).filter(Boolean);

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
        sort: 'popular', query: 'wlw', tags: ['omegaverse'], excludedTags: ['ntr'], fandoms: ['f1'],
        excludedFandoms: ['f2'], nsfw: true, contentWarnings: false, hideOwned: true, hidePossible: true,
        openDefinition: false, customProvidersOnly: true,
    };
    view.applyFilterState(x, { run: false });
    assert.deepEqual(view.getFilterState(), normalizeSaucepanState(x).state);
    assert.deepEqual(view.getFeatureKeys(), ['hideOwned', 'hidePossible', 'openDefinition', 'customProvidersOnly', 'nsfw']);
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

test('searchSaucepan posts a given body as is', async () => {
    rec.calls.length = 0;
    const body = { text_search: null, order_by: 'name', asc: true, limit: 24, offset: 0 };
    await api.searchSaucepan({ body });
    assert.deepEqual(rec.calls[0], body);
});

test('the view sends the whole state, Any-of groups included', async () => {
    rec.calls.length = 0;
    view.applyFilterState({ sort: 'name_asc', must: { music: true }, anyTags: [['a', 'b']] }, { run: true });
    await tick();
    assert.equal(rec.calls[0].order_by, 'name');
    assert.equal(rec.calls[0].asc, true);
    assert.equal(rec.calls[0].has_music, true);
    assert.deepEqual(rec.calls[0].cnf_tags, [['a', 'b']]);
});

test('a legacy default sort from Settings is mapped', () => {
    view.applyDefaults({ sort: 'saucepan_popular' });
    assert.equal(view.getFilterState().sort, 'popular');
});

// ── The filter sheet ──

test('Saucepan is a filter sheet source, its sections in the designed order', () => {
    assert.equal(view.supportsFilterSheet, true);
    const spec = view.getSheetSpec();
    assert.equal(spec.defaultLine, 'New (Unfiltered) · open definitions');
    const name = (s) => s.type === 'group' ? `group:${s.title}` : s.key ? `${s.type}:${s.key}` : s.type;
    // signed out: no Creators
    assert.deepEqual(spec.sections(fresh()).map(name), [
        'search:query', 'select:sort', 'dateRange:posted', 'group:Content', 'group:Must have',
        'select:groupChats', 'tagPicker', 'group:Fandoms', 'group:Character Library', 'saved',
    ]);
    const tags = flat(spec.sections(fresh())).find(s => s.type === 'tagPicker');
    assert.deepEqual([tags.inc, tags.exc, tags.groups], ['tags', 'excludedTags', 'anyTags']);
});

test('the sort help line explains the two News', () => {
    const sort = view.getSheetSpec().sections(fresh()).find(s => s.key === 'sort');
    assert.deepEqual(sort.options.map(o => o.value), SAUCEPAN_SORTS);
    assert.match(sort.help({ ...fresh(), sort: 'new' }), /New filters releases to reduce spam/);
    assert.match(sort.help({ ...fresh(), sort: 'new_unfiltered' }), /Shows every new companion/);
    assert.equal(sort.help({ ...fresh(), sort: 'popular' }), null);
});

test('the sheet holds every filter, wired to the state', () => {
    const keys = sectionKeys(view.getSheetSpec().sections(fresh()));
    for (const k of ['query', 'sort', 'posted', 'contentWarnings', 'nsfw', 'extraSpicy', 'must.portraits', 'must.collections',
        'must.lorebooks', 'must.playbooks', 'must.music', 'must.scenarios', 'openDefinition', 'groupChats',
        'matchAllFandoms', 'hideOwned', 'hidePossible', 'customProvidersOnly']) {
        assert.ok(keys.includes(k), k);
    }
    const fandoms = flat(view.getSheetSpec().sections(fresh())).find(s => s.type === 'triList');
    assert.equal(fandoms.rowsKey, 'fandoms');
});

test('signed out: no Creators section, and no creator_follow_filter is sent', async () => {
    const spec = view.getSheetSpec();
    assert.ok(!sectionKeys(spec.sections(fresh())).includes('creators'));
    // the sheet's own reduce puts it back, too
    assert.equal(spec.reduce(fresh(), { type: 'set', key: 'creators', value: 'following' }).creators, 'all');
    rec.calls.length = 0;
    view.applyFilterState({ creators: 'following' }, { run: true });
    await tick();
    assert.equal(rec.calls.length, 1);
    assert.equal('creator_follow_filter' in rec.calls[0], false);
    assert.equal(view.getFilterState().creators, 'all');
});

test('the sticky openDefinition feature applies before the first load', async () => {
    const saved = env.store.get('browseSaved');
    env.store.set('browseSaved', { saucepan: { features: { openDefinition: false, hideOwned: true } } });
    try {
        rec.calls.length = 0;
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        assert.equal(rec.calls.length, 1);
        assert.equal(rec.calls[0].open_definition_only, false);
        assert.equal(view.getFilterState().hideOwned, true);
    } finally {
        env.store.set('browseSaved', saved);
    }
});

test('tag chips: Saucepan’s whole list in its order, no counts and nothing more to fetch (the sheet pages it)', () => {
    const spec = view.getSheetSpec();
    const first = spec.lookups(withUi(fresh()));
    assert.deepEqual(first.tags.slice(0, SAUCEPAN_TAG_LIST.length).map(r => r.slug), SAUCEPAN_TAG_LIST.map(t => t.slug));
    assert.equal(first.tags[0].label, SAUCEPAN_TAG_LIST[0].label);
    assert.equal(first.tags[0].count, null);
    assert.equal(first.tagsMore, undefined);
    assert.equal(spec.onMore, undefined);
});

test('tag chips: typed text matches the label or the slug, and a minus in front still finds the tag', () => {
    const spec = view.getSheetSpec();
    const rows = spec.lookups(withUi(fresh(), { text: { tags: 'lesbian' } })).tags;
    assert.ok(rows.some(r => r.slug === 'wlw' && r.label === SAUCEPAN_TAG_LIST.find(t => t.slug === 'wlw').label), JSON.stringify(rows));
    assert.ok(rows.every(r => /lesbian/i.test(r.label) || r.slug.includes('lesbian')));
    // slug words, typed with spaces, and a leading minus
    assert.ok(spec.lookups(withUi(fresh(), { text: { tags: '-slow burn' } })).tags.some(r => r.slug === 'slow_burn'));
    // the chip knows where the tag sits
    assert.equal(spec.lookups(withUi({ ...fresh(), excludedTags: ['wlw'] }, { text: { tags: 'lesbian' } }))
        .tags.find(r => r.slug === 'wlw').place, 'exc');
});

test('tag rows include tags seen in results, named from the slug', async () => {
    replies.search = () => ({ companions: [{ id: 'c1', name: 'X', tags: ['brand_new_tag'] }], total_count: 1 });
    try {
        view.applyFilterState({ query: 'seen tags' }, { run: true });
        await tick();
        const rows = view.getSheetSpec().lookups(withUi(fresh(), { text: { tags: 'brand new' } })).tags;
        assert.deepEqual(rows.map(r => [r.slug, r.label]), [['brand_new_tag', 'brand new tag']]);
    } finally {
        replies.search = () => ({ companions: [], total_count: 0 });
    }
});

test('chips use the site’s tag names', () => {
    const spec = view.getSheetSpec();
    const st = { ...fresh(), tags: ['wlw'], fandoms: [] };
    const wlw = SAUCEPAN_TAG_LIST.find(t => t.slug === 'wlw').label;
    assert.equal(spec.chips(st).find(c => c.id === 'tag:wlw').label, `+ ${wlw}`);
    assert.equal(spec.chips({ ...fresh(), tags: ['not_a_listed_tag'] }).find(c => c.id === 'tag:not_a_listed_tag').label, '+ not a listed tag');
});

test('an empty or failed fandom list is asked for once per sheet open, and redraws nothing', async () => {
    replies.fandoms = () => [];
    const spec = view.getSheetSpec();
    const base = Object.getPrototypeOf(Object.getPrototypeOf(view));
    const { openFilterSheet } = base;
    const { refreshFilterSheet } = view;
    let redraws = 0;
    // an open sheet: every redraw asks for its lookups again
    view.refreshFilterSheet = () => { redraws++; spec.lookups(withUi(fresh())); };
    base.openFilterSheet = () => {}; // no DOM here; the view's own part still runs
    try {
        view.openFilterSheet();
        fandomAsks = 0;
        for (let i = 0; i < 5; i++) spec.lookups(withUi(fresh()));
        await tick();
        await tick();
        assert.equal(fandomAsks, 1);
        assert.equal(redraws, 0);
        assert.deepEqual(spec.lookups(withUi(fresh())).fandoms, []);
        // the next opening asks again
        view.openFilterSheet();
        spec.lookups(withUi(fresh()));
        await tick();
        assert.equal(fandomAsks, 2);
        assert.equal(redraws, 0);
        // a list that arrives redraws once
        replies.fandoms = () => [
            { id: 'bg3', display_name: "Baldur's Gate 3" },
            { id: 'ow', display_name: 'Overwatch', search_terms: 'blizzard' },
            { id: 'hk', display_name: 'Hollow Knight' },
        ];
        view.openFilterSheet();
        spec.lookups(withUi(fresh()));
        await tick();
        assert.equal(fandomAsks, 3);
        assert.equal(redraws, 1);
        assert.deepEqual(spec.lookups(withUi(fresh())).fandoms.map(r => r.value), ['bg3', 'hk', 'ow']);
        // a list in hand: no more asking
        view.openFilterSheet();
        spec.lookups(withUi(fresh()));
        await tick();
        assert.equal(fandomAsks, 3);
    } finally {
        base.openFilterSheet = openFilterSheet;
        view.refreshFilterSheet = refreshFilterSheet;
    }
});

test('fandoms: rows from Saucepan’s list, filtered; a chip ✕ removes; chips show names', async () => {
    replies.fandoms = () => [
        { id: 'bg3', display_name: "Baldur's Gate 3" },
        { id: 'ow', display_name: 'Overwatch', search_terms: 'blizzard' },
        { id: 'hk', display_name: 'Hollow Knight' },
    ];
    const spec = view.getSheetSpec();
    const st = { ...fresh(), fandoms: ['bg3'], excludedFandoms: ['ow'] };
    openSheet(); // the list is asked for once per opening
    spec.lookups(withUi(st)); // asks for the list if it isn't here yet
    await tick();
    const all = spec.lookups(withUi(st));
    assert.deepEqual(all.fandoms.map(r => [r.value, r.label, r.state]),
        [['bg3', "Baldur's Gate 3", 'inc'], ['hk', 'Hollow Knight', undefined], ['ow', 'Overwatch', 'exc']]);
    assert.deepEqual(spec.lookups(withUi(st, { text: { fandoms: 'BLIZZ' } })).fandoms.map(r => r.value), ['ow']);
    // chips cover every choice, whatever the rows show, and their ✕ removes
    assert.deepEqual(spec.lookups(withUi(st, { text: { fandoms: 'hollow' } })).chosen.fandoms, [
        { key: 'fandoms:remove', value: 'bg3', label: "Baldur's Gate 3", state: 'inc' },
        { key: 'fandoms:remove', value: 'ow', label: 'Overwatch', state: 'exc' },
    ]);
    const after = spec.reduce(withUi(st), { type: 'toggle', key: 'fandoms:remove', value: 'ow' });
    assert.deepEqual([after.fandoms, after.excludedFandoms], [['bg3'], []]);
    // a row cycles include → exclude → off
    const cycled = spec.reduce(withUi(st), { type: 'toggle', key: 'fandoms', value: 'bg3' });
    assert.deepEqual([cycled.fandoms, cycled.excludedFandoms], [[], ['ow', 'bg3']]);
    const labels = spec.chips(st).map(c => c.label);
    assert.ok(labels.includes("+ Baldur's Gate 3") && labels.includes('− Overwatch'), labels.join(' | '));
});

test('Spicy and Content warnings are kept in the existing settings', () => {
    view.applyFilterState({ ...fresh(), nsfw: true, contentWarnings: false }, { run: false });
    assert.equal(env.store.get('saucepanNsfw'), true);
    assert.equal(env.store.get('saucepanHideExtreme'), true);
    view.applyFilterState(fresh(), { run: false });
    assert.equal(env.store.get('saucepanNsfw'), false);
    assert.equal(env.store.get('saucepanHideExtreme'), false);
});

test('a Character Library switch re-shows the grid without asking Saucepan again', async () => {
    view.applyFilterState(fresh(), { run: true });
    await tick();
    rec.calls.length = 0;
    view.applyFilterState({ ...fresh(), hideOwned: true }, { run: true });
    await tick();
    assert.equal(rec.calls.length, 0);
    view.applyFilterState({ ...fresh(), hideOwned: true, nsfw: true }, { run: true });
    await tick();
    assert.equal(rec.calls.length, 1);
});

test('the result line shows Saucepan’s total for the search that ran', async () => {
    const line = env.fakeEl();
    env.elements.set('saucepanResultLine', line);
    try {
        replies.search = () => ({ companions: companions(80), total_count: 1234 });
        view.applyFilterState({ ...fresh(), query: 'result line' }, { run: true });
        await tick();
        assert.equal(line.textContent, '1,234 companions');
        replies.search = () => ({ companions: companions(1), total_count: 1 });
        view.applyFilterState({ ...fresh(), query: 'one' }, { run: true });
        await tick();
        assert.equal(line.textContent, '1 companion');
    } finally {
        replies.search = () => ({ companions: [], total_count: 0 });
        env.elements.delete('saucepanResultLine');
    }
});

const companions = (n, prefix = 'c') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}${i}`, tags: [], is_nsfw: false }));

async function lineFor(reply, state = {}) {
    const line = env.fakeEl();
    env.elements.set('saucepanResultLine', line);
    try {
        replies.search = reply;
        view.applyFilterState({ ...fresh(), query: `line ${Math.random()}`, ...state }, { run: true });
        await tick();
        return line.textContent;
    } finally {
        replies.search = () => ({ companions: [], total_count: 0 });
        env.elements.delete('saucepanResultLine');
    }
}

test('Saucepan M1: a total that is whole pages reads as about that many', async () => {
    assert.equal(await lineFor(() => ({ companions: companions(80), total_count: 26352 })), 'about 26,352 companions');
});

test('Saucepan M1: a first page that is not full is the whole result, whatever the total says', async () => {
    assert.equal(await lineFor(() => ({ companions: companions(3), total_count: 24 })), '3 companions');
    assert.equal(await lineFor(() => ({ companions: [], total_count: 24 })), 'No companions');
});

test("Saucepan M1: with CL's own filters on, the line says the count is Saucepan's and some are hidden here", async () => {
    assert.equal(await lineFor(() => ({ companions: companions(80), total_count: 1234 }), { hideOwned: true }),
        '1,234 companions on Saucepan · your filters hide some here');
});

test('Saucepan M2: a saved search from before the full content-warning list says the switch now hides more', async () => {
    const toasts = [];
    const was = globalThis.showToast;
    globalThis.showToast = (m, type) => toasts.push({ m: String(m), type });
    try {
        view.applyFilterState({ query: 'old cw', hideExtreme: true }, { run: false });
        assert.equal(toasts.length, 1, JSON.stringify(toasts));
        assert.match(toasts[0].m, /27/);
        view.applyFilterState({ query: 'old cw again', hideExtreme: true }, { run: false });
        assert.equal(toasts.length, 1, 'said once a session');
        view.applyFilterState({ query: 'new', contentWarnings: false }, { run: false });
        assert.equal(toasts.length, 1);
    } finally { globalThis.showToast = was; }
});

test('Saucepan M2: the Content warnings switch says what turning it off hides', () => {
    const sw = flat(view.getSheetSpec().sections(fresh())).find(s => s.type === 'switches' && s.items.some(i => i.key === 'contentWarnings'));
    assert.match(sw.items.find(i => i.key === 'contentWarnings').hint, /27/);
});

test('Saucepan M10: browsing a creator, the strip shows only what the creator list applies, and ✕ on one stays on the creator', async () => {
    view.applyFilterState({ ...fresh(), tags: ['omegaverse'], sort: 'popular', hideOwned: true }, { run: true });
    await tick();
    view.browseCreator('someone', { name: 'Someone' });
    await tick();
    const strip = view._sheetTopContent().strip;
    assert.doesNotMatch(strip, /omegaverse|Omegaverse/);
    assert.match(strip, /Hide owned/);
    rec.calls.length = 0;
    rec.creatorAsks = 0;
    view._removeChip('hideOwned');
    await tick();
    assert.equal(rec.calls.length, 0, 'it left the creator for a search');
    assert.equal(view.getFilterState().hideOwned, false);
    // with nothing that applies left, the line names the creator
    assert.match(view._sheetTopContent().strip, /Someone/);
    view.applyFilterState(fresh(), { run: true });
    await tick();
});

test('Saucepan M12: the Filters button counts the chips in force', async () => {
    const label = env.fakeEl();
    env.elements.set('saucepanFiltersBtnLabel', label);
    try {
        view.applyFilterState({ ...fresh(), hideOwned: true, tags: ['omegaverse'] }, { run: false });
        const n = view._sheetTopContent().filterCount;
        assert.ok(n > 0, String(n));
        assert.equal(label.textContent, `Filters (${n})`);
    } finally {
        env.elements.delete('saucepanFiltersBtnLabel');
        view.applyFilterState(fresh(), { run: false });
    }
});

test('the footer has no live count', () => {
    assert.equal(view.getSheetSpec().countText, undefined);
});

test('the toolbar keeps Filters and Refresh; the old dropdowns and the NSFW button are gone', () => {
    const bar = view.renderFilterBar();
    for (const id of ['saucepanFiltersBtn', 'saucepanRefreshBtn']) assert.match(bar, new RegExp(`id="${id}"`));
    for (const id of ['saucepanTagsBtn', 'saucepanFandomsBtn', 'saucepanFiltersDropdown', 'saucepanNsfwToggle', 'saucepanSortSelect']) {
        assert.doesNotMatch(bar, new RegExp(`id="${id}"`), id);
    }
    assert.equal(view.mobileFilterIds.refresh, 'saucepanRefreshBtn');
    const page = view.renderView();
    assert.ok(page.indexOf('id="saucepanSheetTop"') < page.indexOf('id="saucepanSearchInput"'));
    for (const id of ['saucepanCreatorBanner', 'saucepanCreatorSearchInput', 'saucepanPolicyNote']) assert.match(page, new RegExp(`id="${id}"`));
});

test('Settings > Online offers the 15 sorts', () => {
    assert.deepEqual(view.getSettingsConfig().browseSortOptions.map(o => o.value), SAUCEPAN_SORTS);
});

test('the sheet’s own tag chips are named from the list, and the empty box lists "All tags"', () => {
    const spec = view.getSheetSpec();
    const tags = flat(spec.sections(fresh())).find(s => s.type === 'tagPicker');
    assert.equal(tags.emptyTitle, 'All tags');
    const { tagLabel } = spec.lookups(withUi(fresh()));
    assert.equal(tagLabel('wlw'), SAUCEPAN_TAG_LIST.find(t => t.slug === 'wlw').label);
    assert.equal(tagLabel('not_listed'), 'not listed');
});

test('Spicy stays as the user leaves it through Reset and Clear all', () => {
    view.applyFilterState({ ...fresh(), nsfw: true, tags: ['elf'] }, { run: false });
    assert.equal(view._resetState().nsfw, true);
    view._clearAll();
    assert.equal(view.getFilterState().nsfw, true);
    assert.deepEqual(view.getFilterState().tags, []);
    assert.equal(env.store.get('saucepanNsfw'), true);
    assert.equal(env.store.get('browseSaved').saucepan.features.nsfw, true);
    view.applyFilterState(fresh(), { run: false });
});

test('on activate the saucepanNsfw setting and the stored Spicy feature agree; the setting decides', async () => {
    const saved = env.store.get('browseSaved');
    try {
        // first run: no stored Spicy, the setting says on
        env.store.set('saucepanNsfw', true);
        env.store.set('browseSaved', { saucepan: { features: { hideOwned: true } } });
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        assert.equal(view.getFilterState().nsfw, true);
        assert.equal(env.store.get('browseSaved').saucepan.features.nsfw, true);
        assert.equal(env.store.get('browseSaved').saucepan.features.hideOwned, true);
        // they disagree: the setting wins, and the feature follows it
        env.store.set('saucepanNsfw', false);
        env.store.set('browseSaved', { saucepan: { features: { nsfw: true } } });
        rec.calls.length = 0;
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        assert.equal(view.getFilterState().nsfw, false);
        assert.equal(rec.calls[0].sus, false);
        assert.equal(env.store.get('browseSaved').saucepan.features.nsfw, false);
    } finally {
        env.store.set('browseSaved', saved);
        env.store.set('saucepanNsfw', false);
    }
});

test('a legacy default sort in Settings is rewritten once to its new value', async () => {
    env.store.set('providerDefaults', { saucepan: { sort: 'saucepan_trending', hideOwned: true }, chub: { sort: 'saucepan_new' } });
    try {
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        assert.deepEqual(env.store.get('providerDefaults'), { saucepan: { sort: 'trending', hideOwned: true }, chub: { sort: 'saucepan_new' } });
        // a current value is left alone
        const before = env.store.get('providerDefaults');
        view.activate(env.fakeEl(), { domRecreated: true });
        await tick();
        assert.equal(env.store.get('providerDefaults'), before);
    } finally {
        env.store.delete('providerDefaults');
    }
});

// Last: once a user is known the session keeps it.
test('signed in: Creators shows and is sent', async () => {
    replies.me = () => ({ id: 'u1', handle: 'me' });
    view.activate(env.fakeEl(), {});
    await tick();
    const spec = view.getSheetSpec();
    const creators = spec.sections(fresh()).find(s => s.key === 'creators');
    assert.deepEqual(creators?.options.map(o => o.value), ['all', 'following', 'not_following']);
    rec.calls.length = 0;
    view.applyFilterState({ ...fresh(), creators: 'following' }, { run: true });
    await tick();
    assert.equal(rec.calls[0].creator_follow_filter, 'following');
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
