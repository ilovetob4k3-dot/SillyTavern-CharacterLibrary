import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

// cardex-api.js reaches provider-utils.js, which only loads after core-api.js (as in the app).
installBrowseEnv();
await import('../modules/core-api.js');
const {
    CARDEX_DEFAULT_STATE, normalizeCardexState, cardexParams, cardexChips, reduceCardex, countCardexFilters,
} = await import('../modules/providers/cardex/cardex-filters.js');

const today = new Date('2026-12-22T12:00:00Z');
const make = (over = {}) => ({ ...structuredClone(CARDEX_DEFAULT_STATE), ...over });
const params = (over, page = 1) => cardexParams(make(over), page, today);
const chip = (over, id) => cardexChips(make(over)).find(c => c.id === id);
const labels = (over) => cardexChips(make(over)).map(c => c.label);

// Freezes the input so any mutation throws.
function freeze(o) {
    Object.values(o).forEach(v => { if (v && typeof v === 'object') freeze(v); });
    return Object.freeze(o);
}
const act = (state, action) => reduceCardex(freeze(state), action);

test('the default state sends only the sort', () => {
    assert.equal(cardexParams(CARDEX_DEFAULT_STATE, 1), 'sort=newest');
});

test('turning both cardex defaults off says so in the request', () => {
    assert.ok(params({ minTokens: 0, hasCover: false }).includes('has_cover=false&min_tokens=0'));
});

test('semantic mode sends no fields or sort, and stops at page 10', () => {
    assert.equal(params({ q: 'elf', mode: 'semantic', sort: 'name', fields: ['name'] }, 12), 'mode=semantic&page=10&q=elf');
});

test('text mode sends fields only when some are on, stops at page 417, and needs words for relevance', () => {
    assert.equal(params({ fields: ['lorebook', 'name'] }), 'fields=name,lorebook&sort=newest');
    assert.equal(params({ fields: [] }), 'sort=newest');
    assert.equal(params({}, 900), 'page=417&sort=newest');
    assert.equal(params({ sort: 'relevance' }), 'sort=newest');
    assert.equal(params({ sort: 'relevance', q: 'elf' }), 'q=elf&sort=relevance');
});

test('tags, sources, kind, rating, tokens and the switches map to their parameters', () => {
    assert.equal(params({
        tags: ['b', 'a'], anyTags: [['c', 'd'], ['e', 'f']], notTags: ['g'], source: ['chub', 'risuai'], notSource: ['booru'],
        nsfw: 'only', kind: 'character', minTokens: 2000, maxTokens: 500, excludeForks: true,
        deletedAll: true, deletedSome: true, hideOwned: true, hidePossible: true,
    }), 'any_tags=c|d,e|f&deleted_from_any_source=true&deleted_from_source=true&exclude_forks=true&kind=character'
        + '&max_tokens=2000&min_tokens=500&not_source=booru&not_tags=g&nsfw=only&sort=newest&source=chub,risuai&tags=a,b');
});

test('Chub marks are sent only when Chub is the one included source', () => {
    assert.ok(!params({ source: ['chub', 'janitorai'], chubVerified: true }).includes('chub_verified'));
    assert.ok(!params({ chubRecommended: true }).includes('chub_recommended'));
    assert.ok(params({ source: ['chub'], chubVerified: true }).includes('chub_verified=true'));
    assert.ok(params({ source: ['chub'], chubRecommended: true }).includes('chub_recommended=true'));
});

test('authors go as author, any_author or not_author', () => {
    assert.ok(params({ authors: ['chub/a'] }).startsWith('author=chub/a&'));
    assert.ok(params({ authors: ['chub/a', 'risuai/b'] }).startsWith('any_author=chub/a,risuai/b&'));
    assert.equal(params({ authors: ['chub/a'], authorMode: 'exclude' }), 'not_author=chub/a&sort=newest');
});

test('commas and backslashes in an author list are escaped as the site does', () => {
    assert.ok(params({ authors: ['chub/a,b', 'chub/c\\d'] }).startsWith('any_author=chub/a%5C,b,chub/c%5C%5Cd&'));
});

test('date presets count back from today in UTC', () => {
    assert.ok(params({ added: { preset: 'week' } }).includes('added_after=2026-12-15'));
    assert.ok(params({ added: { preset: 'day' } }).includes('added_after=2026-12-21'));
    assert.ok(params({ created: { preset: 'month' } }).includes('created_after=2026-11-22'));
    assert.ok(params({ created: { preset: 'year' } }).includes('created_after=2025-12-22'));
    assert.equal(params({ added: { preset: 'custom', from: '', to: '2026-01-31' } }), 'added_before=2026-01-31&sort=newest');
});

test('ruling 4: partial or impossible dates are kept in the state but not sent', () => {
    for (const bad of ['0002-01-15', '2026-02-30', '2026-13-01', '2026-1-1', 'soon']) {
        const added = { preset: 'custom', from: bad, to: '' };
        assert.equal(normalizeCardexState(make({ added })).state.added.from, bad);
        assert.equal(params({ added }), 'sort=newest');
        assert.equal(chip({ added }, 'added'), undefined);
    }
    assert.ok(params({ added: { preset: 'custom', from: '2024-02-29', to: '' } }).includes('added_after=2024-02-29'));
});

test('v1 search: a plain author name is dropped and said so', () => {
    const { state, dropped } = normalizeCardexState({ q: 'x', author: 'Bob', anyTags: [['a', 'b']], minTokens: null });
    assert.deepEqual(dropped, ['author']);
    assert.deepEqual(state.anyTags, [['a', 'b']]);
    assert.equal(state.minTokens, 300);
});

test('v1 search: kind and excludeForks are kept, nothing dropped', () => {
    const { state, dropped } = normalizeCardexState({ kind: 'both', excludeForks: true, author: '', maxTokens: null });
    assert.equal(state.kind, 'both');
    assert.equal(state.excludeForks, true);
    assert.deepEqual(dropped, []);
});

test('an author written as source/handle is kept; an id without a slash is dropped', () => {
    assert.deepEqual(normalizeCardexState({ author: 'chub/bob' }).state.authors, ['chub/bob']);
    const { state, dropped } = normalizeCardexState({ authors: ['chub/a', 'bob', 'chub/a'] });
    assert.deepEqual(state.authors, ['chub/a']);
    assert.deepEqual(dropped, ['authors']);
});

test('normalize slugs tags, keeps a tag in its first place only, and applies the limits', () => {
    const { state } = normalizeCardexState({ tags: ['Big Elf'], anyTags: [['big-elf', 'orc', 'mage']], notTags: ['ORC', 'x'] });
    assert.deepEqual([state.tags, state.anyTags, state.notTags], [['big-elf'], [['orc', 'mage']], ['x']]);

    const many = (p, n) => Array.from({ length: n }, (_, i) => p + i);
    const big = normalizeCardexState({ tags: many('i', 19), anyTags: [['a', 'b']], notTags: ['z'], authors: many('chub/', 25) });
    assert.deepEqual([big.state.tags.length, big.state.anyTags, big.state.notTags], [20, [], []]);
    assert.equal(big.state.tags[19], 'a');
    assert.equal(big.state.authors.length, 20);
    assert.deepEqual(big.dropped, ['anyTags', 'notTags', 'authors']);
});

test('unusable values fall back to the default and are named', () => {
    const { state, dropped } = normalizeCardexState({
        sort: 'best', mode: 'x', fields: ['name', 'nope'], nsfw: 'x', kind: 'x', source: ['chub', 'nope'], minTokens: -1, added: { preset: 'decade' },
    });
    assert.deepEqual(state, make({ source: ['chub'], fields: ['name'] }));
    assert.deepEqual(dropped, ['mode', 'fields', 'sort', 'source', 'nsfw', 'kind', 'minTokens', 'added']);
});

test('ruling 3: typed text is kept as typed in the state, trimmed to compare and send', () => {
    let s = act(make(), { type: 'set', key: 'q', value: 'dark ' });
    s = act(s, { type: 'lookup-unknown' });
    assert.equal(s.q, 'dark ');
    assert.equal(normalizeCardexState(s).state.q, 'dark');
    assert.equal(cardexParams(s, 1), 'q=dark&sort=newest');
});

test('ruling 5: normalize strips _ui and returns every default key', () => {
    const { state, dropped } = normalizeCardexState({ _ui: { orOpen: 'a' } });
    assert.deepEqual(state, CARDEX_DEFAULT_STATE);
    assert.deepEqual(Object.keys(state), Object.keys(CARDEX_DEFAULT_STATE));
    assert.deepEqual(dropped, []);
    assert.deepEqual(normalizeCardexState(null).state, CARDEX_DEFAULT_STATE);
});

test('ruling 6: lorebooks have no default chips and send no min_tokens for the default', () => {
    assert.deepEqual(labels({ kind: 'lorebook' }), ['Lorebooks']);
    assert.equal(params({ kind: 'lorebook' }), 'kind=lorebook&sort=newest');
});

test('the default state has exactly the two default chips and counts nothing', () => {
    assert.deepEqual(cardexChips(CARDEX_DEFAULT_STATE).map(c => [c.label, c.tone, c.patch]), [
        ['Under 300 tokens hidden (default)', 'default', { minTokens: 0 }],
        ['No cover hidden (default)', 'default', { hasCover: false }],
    ]);
    assert.equal(countCardexFilters(CARDEX_DEFAULT_STATE), 0);
});

test('default chips show only where cardex applies that default', () => {
    for (const maxTokens of [null, 300, 900]) assert.ok(chip({ maxTokens }, 'minTokens'), `max ${maxTokens}`);
    for (const maxTokens of [299, 0]) {
        assert.equal(chip({ maxTokens }, 'minTokens'), undefined, `max ${maxTokens}`);
        assert.ok(chip({ maxTokens }, 'hasCover'));
    }
    assert.equal(chip({ kind: 'lorebook' }, 'minTokens'), undefined);
    assert.equal(chip({ kind: 'lorebook' }, 'hasCover'), undefined);
    for (const kind of ['character', 'character_lorebook']) {
        assert.ok(chip({ kind }, 'minTokens'));
        assert.ok(chip({ kind }, 'hasCover'));
    }
    assert.equal(countCardexFilters(make({ maxTokens: 299 })), 1);
});

test('enter only adds: a tag already where it would go stays there', () => {
    for (const [over, value] of [[{ tags: ['elf'] }, 'Elf'], [{ notTags: ['elf'] }, '-elf']]) {
        const before = make({ ...over, _ui: { text: { tags: value } } });
        const s = act(structuredClone(before), { type: 'enter', key: 'tags', value });
        assert.deepEqual(s, { ...before, _ui: { text: { tags: '' } } });
    }
    assert.deepEqual(act(make({ notTags: ['elf'] }), { type: 'enter', key: 'tags', value: 'elf' }).tags, ['elf']);
    assert.deepEqual(act(make({ tags: ['elf'] }), { type: 'enter', key: 'tags', value: '-elf' }).notTags, ['elf']);
});

test('every difference from the defaults has a chip whose patch undoes it', () => {
    const over = {
        q: 'elf', fields: ['name'], tags: ['a'], anyTags: [['b', 'c']], notTags: ['d'], authors: ['chub/bob'], source: ['chub'],
        notSource: ['booru'], chubVerified: true, chubRecommended: true, nsfw: 'exclude', kind: 'character', minTokens: 0,
        maxTokens: 900, added: { preset: 'week', from: '', to: '' }, created: { preset: 'custom', from: '2026-01-01', to: '' },
        excludeForks: true, hasCover: false, deletedAll: true, deletedSome: true, sort: 'name', hideOwned: true, hidePossible: true,
    };
    const chips = cardexChips(make(over));
    assert.equal(countCardexFilters(make(over)), chips.length);
    assert.equal(new Set(chips.map(c => c.id)).size, chips.length);
    let s = make(over);
    for (let i = 0; i < 40; i++) {
        const c = cardexChips(s).findLast(x => x.tone !== 'default');
        if (!c) break;
        s = { ...s, ...c.patch };
    }
    assert.deepEqual(normalizeCardexState(s).state, CARDEX_DEFAULT_STATE);
});

test('Chub marks without Chub as the only source have no chip, as they are not sent', () => {
    assert.equal(chip({ chubVerified: true }, 'chubVerified'), undefined);
    assert.ok(chip({ chubVerified: true, source: ['chub'] }, 'chubVerified'));
});

test('semantic mode shows no chip for sort or search-in, which it ignores', () => {
    assert.deepEqual(labels({ mode: 'semantic', q: 'elf', sort: 'name', fields: ['name'] }),
        ['“elf” (semantic)', 'Under 300 tokens hidden (default)', 'No cover hidden (default)']);
});

test('set writes a dotted key without touching the input', () => {
    const s = act(make(), { type: 'set', key: 'added.from', value: '2026-01-01' });
    assert.equal(s.added.from, '2026-01-01');
    assert.equal(s.added.preset, 'any');
});

test('toggle flips a boolean, or adds and removes a value of a list', () => {
    assert.equal(act(make(), { type: 'toggle', key: 'excludeForks' }).excludeForks, true);
    const s = act(make(), { type: 'toggle', key: 'fields', value: 'name' });
    assert.deepEqual(s.fields, ['description', 'character', 'lorebook']);
    assert.deepEqual(act(s, { type: 'toggle', key: 'fields', value: 'name' }).fields, ['description', 'character', 'lorebook', 'name']);
});

test('tag: plus and minus change the tags and close the or-with list', () => {
    assert.deepEqual(act(make(), { type: 'tag', op: 'plus', tag: 'knight' }).tags, ['knight']);
    const s = act(make({ _ui: { orOpen: 'wlw' } }), { type: 'tag', op: 'minus', tag: 'wlw' });
    assert.deepEqual(s.notTags, ['wlw']);
    assert.equal(s._ui.orOpen, null);
});

test('tag: or on an ungrouped tag opens and closes its list; on a grouped tag it ungroups', () => {
    let s = act(make(), { type: 'tag', op: 'or', tag: 'elf' });
    assert.equal(s._ui.orOpen, 'elf');
    assert.deepEqual(s.tags, []);
    s = act(s, { type: 'tag', op: 'or', tag: 'elf' });
    assert.equal(s._ui.orOpen, null);
    s = act(make({ anyTags: [['a', 'b', 'c']] }), { type: 'tag', op: 'or', tag: 'c' });
    assert.deepEqual(s.anyTags, [['a', 'b']]);
    s = act(s, { type: 'tag', op: 'dropGroup', target: { group: 0 } });
    assert.deepEqual(s.anyTags, []);
});

test('author: toggle adds up to 20 and removes; mode keeps the list', () => {
    let s = act(make(), { type: 'author', op: 'toggle', id: 'chub/a' });
    s = act(s, { type: 'author', op: 'mode', value: 'exclude' });
    assert.deepEqual([s.authors, s.authorMode], [['chub/a'], 'exclude']);
    assert.deepEqual(act(s, { type: 'author', op: 'toggle', id: 'chub/a' }).authors, []);
    const full = make({ authors: Array.from({ length: 20 }, (_, i) => 'chub/' + i) });
    assert.equal(act(full, { type: 'author', op: 'toggle', id: 'chub/x' }).authors.length, 20);
});

test('source: toggle follows the Include/Exclude tab and never leaves a source in both', () => {
    const toggle = { type: 'source', op: 'toggle', key: 'source', value: 'chub' };
    let s = act(make(), toggle);
    assert.deepEqual([s.source, s.notSource], [['chub'], []]);
    s = act({ ...s, _ui: { mode: { source: 'out' } } }, toggle);
    assert.deepEqual([s.source, s.notSource], [[], ['chub']]);
    s = act(s, toggle);
    assert.deepEqual([s.source, s.notSource], [[], []]);
});

test('date: a preset clears the custom dates; custom keeps them', () => {
    let s = act(make(), { type: 'date', key: 'added', part: 'preset', value: 'custom' });
    s = act(s, { type: 'date', key: 'added', part: 'from', value: '0002-01-15' });
    assert.deepEqual(s.added, { preset: 'custom', from: '0002-01-15', to: '' });
    s = act(s, { type: 'date', key: 'added', part: 'preset', value: 'week' });
    assert.deepEqual(s.added, { preset: 'week', from: '', to: '' });
});

test('enter: adds a must-have, or with - a must-not, and empties the box', () => {
    const typed = { _ui: { text: { tags: 'x' } } };
    let s = act(make(typed), { type: 'enter', key: 'tags', value: ' Big Elf ' });
    assert.deepEqual(s.tags, ['big-elf']);
    assert.equal(s._ui.text.tags, '');
    s = act(make(typed), { type: 'enter', key: 'tags', value: '- wlw' });
    assert.deepEqual(s.notTags, ['wlw']);
    const same = make(typed);
    for (const value of ['', '  ', '-']) assert.equal(reduceCardex(same, { type: 'enter', key: 'tags', value }), same);
});

test('unknown actions return the state itself', () => {
    const s = make();
    for (const a of [{ type: 'nope' }, { type: 'source', op: 'mode', key: 'source', value: 'out' }, { type: 'enter', key: 'x', value: 'a' }]) {
        assert.equal(reduceCardex(s, a), s);
    }
});

test('semantic without words is an ordinary text search, as cardex returns nothing for it', () => {
    for (const q of ['', '   ']) {
        const over = { q, mode: 'semantic', sort: 'name', fields: ['name'] };
        assert.equal(params(over, 12), 'fields=name&page=12&sort=name');
        assert.deepEqual(labels(over).filter(l => !l.includes('(default)')), ['Search in: Name', 'Name A–Z']);
    }
    assert.equal(chip({ mode: 'semantic' }, 'mode'), undefined);
});

test('enter splits a typed list on commas, each part on its own', () => {
    const enter = (value, over) => act(make(over), { type: 'enter', key: 'tags', value });
    let s = enter('female, oc, -Big Elf, ,a|b');
    assert.deepEqual([s.tags, s.notTags], [['female', 'oc', 'ab'], ['big-elf']]);
    assert.equal(s._ui.text.tags, '');
    s = enter('female,new', { tags: ['female'] });
    assert.deepEqual(s.tags, ['female', 'new']);
    const same = make();
    for (const value of [',', ' , - , |']) assert.equal(reduceCardex(same, { type: 'enter', key: 'tags', value }), same);
});

test('enter stops adding at 20 tags', () => {
    const tags = Array.from({ length: 19 }, (_, i) => 't' + i);
    const s = act(make({ tags }), { type: 'enter', key: 'tags', value: 'a,b,-c' });
    assert.deepEqual([s.tags.length, s.tags[19], s.notTags], [20, 'a', []]);
});

test('stored tags never carry the list or group separators', () => {
    const { state } = normalizeCardexState({ tags: ['a,b', 'c|d'], anyTags: [['e,f', 'g']], notTags: ['h,-i', '|'] });
    assert.deepEqual([state.tags, state.anyTags, state.notTags], [['a', 'b', 'cd'], [['e', 'f', 'g']], ['h', '-i']]);
    assert.equal(params({ anyTags: [['x|y', 'z']] }), 'any_tags=xy|z&sort=newest');
    const full = normalizeCardexState({ tags: [...Array.from({ length: 19 }, (_, i) => 't' + i), 'a,b'] });
    assert.equal(full.state.tags.length, 20);
    assert.deepEqual(full.dropped, ['tags']);
});

const ELF = '\uFE0F-elf'; // cardex's own slug for "elf"; it takes the typed "elf" for the same tag

test('normalize keeps one slug per cardex tag: a leading U+FE0F and "-" and the case do not count', () => {
    const { state } = normalizeCardexState({ tags: ['elf', ELF], anyTags: [[`${ELF}`, 'orc']], notTags: ['\uFE0F-ELF', '-elf', 'x'] });
    assert.deepEqual([state.tags, state.anyTags, state.notTags], [['elf', 'orc'], [], ['x']]);
    assert.equal(params({ tags: [ELF, 'elf'] }), `sort=newest&tags=${encodeURIComponent(ELF)}`);
});

test('tag: the same cardex tag under another slug is the chosen one; adding it again does nothing', () => {
    const base = make({ tags: ['elf'] });
    assert.equal(act(base, { type: 'tag', op: 'plus', tag: ELF }), base, 'the row\'s + after typed "elf" + Enter');
    assert.equal(act(make({ tags: ['Elf'] }), { type: 'tag', op: 'plus', tag: ELF }).tags[0], 'Elf');
    const excluded = make({ notTags: [ELF] });
    assert.equal(act(excluded, { type: 'tag', op: 'minus', tag: 'elf' }), excluded);
    // other moves take the chosen slug along
    let s = act(make({ tags: ['elf'] }), { type: 'tag', op: 'minus', tag: ELF });
    assert.deepEqual([s.tags, s.notTags], [[], ['elf']]);
    s = act(make({ anyTags: [['elf', 'orc', 'mage']] }), { type: 'tag', op: 'plus', tag: ELF });
    assert.deepEqual([s.tags, s.anyTags], [['elf'], [['orc', 'mage']]]);
    s = act(make({ tags: ['elf', 'orc'] }), { type: 'tag', op: 'orWith', tag: 'orc', target: { tag: ELF } });
    assert.deepEqual([s.tags, s.anyTags], [[], [['elf', 'orc']]]);
});

test('enter: a typed word that is a chosen tag under another slug adds nothing', () => {
    const before = make({ tags: [ELF], _ui: { text: { tags: 'elf' } } });
    const s = act(structuredClone(before), { type: 'enter', key: 'tags', value: 'elf' });
    assert.deepEqual([s.tags, s.notTags], [[ELF], []]);
    assert.deepEqual(act(make({ notTags: [ELF] }), { type: 'enter', key: 'tags', value: '-Elf' }).notTags, [ELF]);
});

// ── M2: the strip shows what is sent, and only that ──

test('M2: Relevance without words gets no chip, as newest is sent', () => {
    assert.equal(params({ sort: 'relevance' }), 'sort=newest');
    assert.equal(chip({ sort: 'relevance' }, 'sort'), undefined);
    assert.equal(countCardexFilters(make({ sort: 'relevance' })), 0);
    assert.equal(chip({ sort: 'relevance', q: 'elf' }, 'sort').label, 'Relevance');
});

test('M2: a minimum above the maximum shows the range that is sent', () => {
    const over = { minTokens: 500, maxTokens: 200 };
    assert.equal(params(over), 'max_tokens=500&min_tokens=200&sort=newest');
    assert.equal(chip(over, 'minTokens').label, '≥ 200 tokens');
    assert.equal(chip(over, 'maxTokens').label, '≤ 500 tokens');
    // each chip takes off what it names, from the search in force (which the view keeps normalised)
    const inForce = normalizeCardexState(make(over)).state;
    assert.deepEqual([inForce.minTokens, inForce.maxTokens], [200, 500]);
    assert.equal(cardexParams({ ...inForce, ...chip(over, 'maxTokens').patch }, 1, today), 'min_tokens=200&sort=newest');
    assert.equal(cardexParams({ ...inForce, ...chip(over, 'minTokens').patch }, 1, today), 'max_tokens=500&sort=newest');
});

test('M2: has_cover does nothing for lorebooks, so they get no cover chip and do not send it', () => {
    assert.equal(chip({ kind: 'lorebook', hasCover: false }, 'hasCover'), undefined);
    assert.equal(params({ kind: 'lorebook', hasCover: false }), 'kind=lorebook&sort=newest');
    assert.ok(chip({ kind: 'both', hasCover: false }, 'hasCover'));
    assert.ok(params({ kind: 'character', hasCover: false }).includes('has_cover=false'));
});

test('M2: no "Search in" box checked searches every field, and the stored search says so', () => {
    assert.equal(params({ fields: [] }), 'sort=newest');
    assert.deepEqual(normalizeCardexState(make({ fields: [] })).state.fields, [...CARDEX_DEFAULT_STATE.fields]);
});
