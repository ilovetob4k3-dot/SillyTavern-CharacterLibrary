import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SAUCEPAN_SORTS, SAUCEPAN_SORT_OPTIONS, SAUCEPAN_DEFAULT_STATE, SAUCEPAN_FEATURE_KEYS, SAUCEPAN_LEGACY_SORTS,
    normalizeSaucepanState, saucepanSearchBody, saucepanChips, reduceSaucepan,
} from '../modules/providers/saucepan/saucepan-filter-state.js';
import { SAUCEPAN_CW_TAGS } from '../modules/providers/saucepan/saucepan-tag-list.js';

const today = new Date('2026-12-22T12:00:00Z');
const make = (over = {}) => ({ ...structuredClone(SAUCEPAN_DEFAULT_STATE), ...over });
const body = (over, opts = {}) => saucepanSearchBody(make(over), { limit: 24, offset: 0, today, ...opts });
const chip = (over, id) => saucepanChips(make(over)).find(c => c.id === id);
const labels = (over) => saucepanChips(make(over)).map(c => c.label);

// Freezes the input so any mutation throws.
function freeze(o) {
    Object.values(o).forEach(v => { if (v && typeof v === 'object') freeze(v); });
    return Object.freeze(o);
}
const act = (state, action) => reduceSaucepan(freeze(state), action);

test('sorts come from the option list, in the table order', () => {
    assert.deepEqual(SAUCEPAN_SORTS, SAUCEPAN_SORT_OPTIONS.map(o => o.value));
    assert.deepEqual(SAUCEPAN_SORT_OPTIONS.map(o => [o.value, o.label, o.orderBy, o.asc]), [
        ['trending', 'Trending', 'trending', false],
        ['popular', 'Most popular', 'popularity', false],
        ['unpopular', 'Least popular', 'popularity', true],
        ['new', 'New', 'created', false],
        ['new_unfiltered', 'New (Unfiltered)', 'created_unfiltered', false],
        ['oldest', 'Oldest first', 'created', true],
        ['updated', 'Recently updated', 'updated', false],
        ['least_updated', 'Least recently updated', 'updated', true],
        ['name_asc', 'Name A–Z', 'name', true],
        ['name_desc', 'Name Z–A', 'name', false],
        ['portraits', 'Most portraits', 'portrait_count', false],
        ['lorebooks', 'Most lorebooks', 'lorebook_count', false],
        ['collections', 'Most collections', 'group_count', false],
        ['scenarios', 'Most scenarios', 'scenario_count', false],
        ['random', 'Random', 'random', false],
    ]);
    assert.deepEqual(SAUCEPAN_FEATURE_KEYS, ['hideOwned', 'hidePossible', 'openDefinition', 'customProvidersOnly', 'nsfw']);
});

test('defaults from nothing', () => {
    const r = normalizeSaucepanState(undefined);
    assert.deepEqual(r.state, SAUCEPAN_DEFAULT_STATE);
    assert.deepEqual(r.dropped, []);
    assert.equal(r.state.sort, 'new_unfiltered');
    assert.equal(r.state.contentWarnings, true);
    assert.equal(r.state.openDefinition, true);
    assert.equal('hideExtreme' in r.state, false);
    assert.equal('showLocked' in r.state, false);
});

test('normalize keeps known keys and reports unusable values', () => {
    const r = normalizeSaucepanState({
        sort: 'gone', tags: ['a', 'a', ''], extra: 5, query: '  hi ', extraSpicy: 'x', groupChats: 'y', creators: 'z',
        posted: { preset: 'decade' },
    });
    assert.equal(r.state.sort, 'new_unfiltered');
    assert.deepEqual(r.state.tags, ['a']);
    assert.equal(r.state.query, 'hi');
    assert.equal('extra' in r.state, false);
    assert.deepEqual(r.dropped, ['sort', 'posted', 'extraSpicy', 'groupChats', 'creators']);
});

test('a tag or fandom keeps one place; a group of one is a must-have', () => {
    const { state } = normalizeSaucepanState({
        tags: ['a'], anyTags: [['a', 'b'], ['c', 'd']], excludedTags: ['c', 'e'], fandoms: ['f'], excludedFandoms: ['f', 'g'],
    });
    assert.deepEqual(state.tags, ['a', 'b']);
    assert.deepEqual(state.anyTags, [['c', 'd']]);
    assert.deepEqual(state.excludedTags, ['e']);
    assert.deepEqual(state.excludedFandoms, ['g']);
});

test('round trip is stable', () => {
    const x = make({
        sort: 'random', query: 'wlw', tags: ['omegaverse'], anyTags: [['elf', 'orc']], excludedTags: ['ntr'],
        fandoms: ['f1'], excludedFandoms: ['f2'], matchAllFandoms: true,
        posted: { preset: 'custom', from: '2026-01', to: '2026-02-03' }, nsfw: true, contentWarnings: false,
        extraSpicy: 'only', must: { portraits: true, collections: true, lorebooks: true, playbooks: true, music: true, scenarios: true },
        openDefinition: false, groupChats: 'same_creator', creators: 'following',
        hideOwned: true, hidePossible: true, customProvidersOnly: true,
    });
    const once = normalizeSaucepanState(x).state;
    assert.deepEqual(once, x);
    assert.deepEqual(normalizeSaucepanState(once).state, once);
});

test('the default body', () => {
    const b = saucepanSearchBody(SAUCEPAN_DEFAULT_STATE, { limit: 24, offset: 0 });
    assert.equal(b.order_by, 'created_unfiltered');
    assert.equal(b.asc, false);
    assert.equal(b.open_definition_only, true);
    assert.equal(b.extra_spicy, null);
    assert.equal(b.text_search, null);
    assert.equal(b.sus, false);
    assert.equal(b.hide_hidden_content, false);
    assert.deepEqual([b.limit, b.offset], [24, 0]);
    assert.deepEqual([b.excluded_tags, b.fandom_tags, b.excluded_fandom_tags], [[], [], []]);
    assert.equal(b.posted_at_from, null);
    assert.equal(b.posted_at_to, null);
    for (const k of ['cnf_tags', 'tags', 'group_chat_filter', 'creator_follow_filter', 'min_portrait_count',
        'min_group_count', 'min_lorebook_count', 'min_scenario_count', 'has_playbook', 'has_music']) {
        assert.equal(k in b, false, k);
    }
});

test('must-have tags and Any-of groups become cnf_tags', () => {
    assert.deepEqual(body({ tags: ['a'], anyTags: [['b', 'c']] }).cnf_tags, [['a'], ['b', 'c']]);
});

test('excluded tags join the persistent ones and, with content warnings off, the warning list', () => {
    assert.deepEqual(body({ excludedTags: ['x'] }, { persistentExclude: ['x', 'y'] }).excluded_tags, ['x', 'y']);
    const off = body({ contentWarnings: false }).excluded_tags;
    assert.equal(SAUCEPAN_CW_TAGS.length, 27);
    for (const t of SAUCEPAN_CW_TAGS) assert.ok(off.includes(t), t);
    assert.deepEqual(body({ contentWarnings: false }, { cwTags: ['z'] }).excluded_tags, ['z']);
});

test('the other filters map to their fields', () => {
    const b = body({
        sort: 'name_asc', query: ' elf ', fandoms: ['f'], excludedFandoms: ['g'], matchAllFandoms: true, nsfw: true,
        extraSpicy: 'only', groupChats: 'any_pairing', creators: 'not_following', openDefinition: false,
        must: { portraits: true, collections: true, lorebooks: true, playbooks: true, music: true, scenarios: true },
    });
    assert.deepEqual(b, {
        text_search: 'elf', excluded_tags: [], fandom_tags: ['f'], excluded_fandom_tags: ['g'], match_all_fandom_tags: true,
        limit: 24, offset: 0, sus: true, extra_spicy: true, order_by: 'name', asc: true, min_portrait_count: 1,
        min_group_count: 1, min_lorebook_count: 1, min_scenario_count: 2, has_playbook: true, has_music: true,
        group_chat_filter: 'any_pairing', creator_follow_filter: 'not_following', posted_at_from: null, posted_at_to: null,
        open_definition_only: false, hide_hidden_content: false,
    });
    assert.equal(body({ extraSpicy: 'hide' }).extra_spicy, false);
    const two = body({ must: { portraits: true, scenarios: true } });
    assert.equal(two.min_portrait_count, 1);
    assert.equal(two.min_scenario_count, 2);
    assert.equal('has_music' in two, false);
});

test('posted presets count back from today; custom dates are sent only when real', () => {
    const from = { day: '2026-12-21', week: '2026-12-15', '2w': '2026-12-08', month: '2026-11-22', '3m': '2026-09-23', '6m': '2026-06-25', year: '2025-12-22' };
    for (const [preset, date] of Object.entries(from)) {
        assert.equal(body({ posted: { preset, from: '', to: '' } }).posted_at_from, date, preset);
    }
    const c = body({ posted: { preset: 'custom', from: '2026-02-30', to: '2026-03-01' } });
    assert.deepEqual([c.posted_at_from, c.posted_at_to], [null, '2026-03-01']);
    const partial = body({ posted: { preset: 'custom', from: '0002-01-15', to: '2026-03' } });
    assert.deepEqual([partial.posted_at_from, partial.posted_at_to], [null, null]);
});

test('old saved searches and features map to the new keys', () => {
    const r = normalizeSaucepanState({ sort: 'saucepan_trending', hideExtreme: true, showLocked: true });
    assert.equal(r.state.sort, 'trending');
    assert.equal(r.state.contentWarnings, false);
    assert.equal(r.state.openDefinition, false);
    assert.deepEqual(r.dropped, []);
    assert.deepEqual(SAUCEPAN_LEGACY_SORTS, { saucepan_new: 'new', saucepan_trending: 'trending', saucepan_popular: 'popular' });
    // a stored showLocked feature is merged over the current state, which already has openDefinition
    assert.equal(normalizeSaucepanState(make({ showLocked: true })).state.openDefinition, false);
});

test('typed text stays as typed until normalised or sent', () => {
    const s = act(make(), { type: 'set', key: 'query', value: 'red ' });
    assert.equal(s.query, 'red ');
    assert.equal(normalizeSaucepanState(s).state.query, 'red');
    assert.equal(saucepanSearchBody(s, { limit: 1, offset: 0 }).text_search, 'red');
    assert.equal(act(make(), { type: 'set', key: '_ui.text.tags', value: 'a ' })._ui.text.tags, 'a ');
});

test('normalize strips _ui and returns every default key', () => {
    const { state } = normalizeSaucepanState({ _ui: { orOpen: 'a' } });
    assert.deepEqual(Object.keys(state), Object.keys(SAUCEPAN_DEFAULT_STATE));
});

test('no chips for the defaults; one per difference', () => {
    assert.deepEqual(saucepanChips(SAUCEPAN_DEFAULT_STATE), []);
    assert.deepEqual(labels({
        query: 'elf', sort: 'oldest', posted: { preset: '2w', from: '', to: '' }, contentWarnings: false, nsfw: true,
        extraSpicy: 'only', must: { portraits: true, collections: true, lorebooks: true, playbooks: true, music: true, scenarios: true },
        groupChats: 'same_collection', creators: 'following', tags: ['a'], anyTags: [['b', 'c']], excludedTags: ['d'],
        fandoms: ['f'], excludedFandoms: ['g'], matchAllFandoms: true, hideOwned: true, hidePossible: true,
        customProvidersOnly: true, openDefinition: false,
    }), [
        '“elf”', '+ a', 'Any of b or c', '− d', '+ f', '− g', 'Match all fandoms', 'Posted past 2 weeks', 'Spicy',
        'Extra spicy only', 'No content warnings', 'Has multiple portraits', 'In collections', 'Has lorebooks',
        'Has playbooks', 'Has music', 'Has scenarios', 'Group chats: same collection', 'Creators: followed',
        'Oldest first', 'Hide owned', 'Hide possible', 'Custom providers allowed', 'Locked too',
    ]);
    assert.equal(chip({ extraSpicy: 'hide' }, 'extraSpicy').label, 'Extra spicy hidden');
    assert.equal(chip({ posted: { preset: 'custom', from: '2026-01-01', to: '' } }, 'posted').label, 'Posted from 2026-01-01');
    assert.equal(chip({ posted: { preset: 'custom', from: '2026-01', to: '' } }, 'posted'), undefined);
});

test('chip patches carry whole values and put the default back', () => {
    const over = { must: { ...SAUCEPAN_DEFAULT_STATE.must, music: true, lorebooks: true }, anyTags: [['a', 'b'], ['c', 'd']] };
    assert.deepEqual(chip(over, 'must:music').patch, { must: { ...SAUCEPAN_DEFAULT_STATE.must, lorebooks: true } });
    assert.deepEqual(chip(over, 'group:0').patch, { anyTags: [['c', 'd']] });
    let state = make({ ...over, sort: 'random', openDefinition: false, contentWarnings: false, tags: ['t'], fandoms: ['f'] });
    for (let n = 0; n < 20 && saucepanChips(state).length; n++) state = { ...state, ...saucepanChips(state)[0].patch };
    assert.deepEqual(state, SAUCEPAN_DEFAULT_STATE);
});

test('action set writes a dotted key', () => {
    assert.equal(act(make(), { type: 'set', key: 'groupChats', value: 'same_creator' }).groupChats, 'same_creator');
});

test('action toggle flips a boolean', () => {
    assert.equal(act(make(), { type: 'toggle', key: 'must.music' }).must.music, true);
    assert.equal(act(make(), { type: 'toggle', key: 'contentWarnings' }).contentWarnings, false);
    assert.equal(act(make(), { type: 'toggle', key: 'nsfw' }).nsfw, true);
});

test('action toggle cycles a fandom and removes it', () => {
    const a = act(make(), { type: 'toggle', key: 'fandoms', value: 'f' });
    assert.deepEqual([a.fandoms, a.excludedFandoms], [['f'], []]);
    const b = act(a, { type: 'toggle', key: 'fandoms', value: 'f' });
    assert.deepEqual([b.fandoms, b.excludedFandoms], [[], ['f']]);
    const c = act(b, { type: 'toggle', key: 'fandoms', value: 'f' });
    assert.deepEqual([c.fandoms, c.excludedFandoms], [[], []]);
    const d = act(b, { type: 'toggle', key: 'fandoms:remove', value: 'f' });
    assert.deepEqual([d.fandoms, d.excludedFandoms], [[], []]);
});

test('action tag groups tags; or on a lone tag opens the choices', () => {
    let s = make({ tags: ['a', 'b'] });
    s = act(s, { type: 'tag', op: 'or', tag: 'a' });
    assert.equal(s._ui.orOpen, 'a');
    s = act(s, { type: 'tag', op: 'orWith', tag: 'a', target: { tag: 'b' } });
    assert.deepEqual([s.tags, s.anyTags, s._ui.orOpen], [[], [['b', 'a']], null]);
    s = act(s, { type: 'tag', op: 'minus', tag: 'a' });
    assert.deepEqual([s.tags, s.anyTags, s.excludedTags], [['b'], [], ['a']]);
});

test('action date sets one part; a preset clears the dates', () => {
    let s = act(make(), { type: 'date', key: 'posted', part: 'preset', value: 'custom' });
    s = act(s, { type: 'date', key: 'posted', part: 'from', value: '2026-0' });
    assert.deepEqual(s.posted, { preset: 'custom', from: '2026-0', to: '' });
    s = act(s, { type: 'date', key: 'posted', part: 'preset', value: 'week' });
    assert.deepEqual(s.posted, { preset: 'week', from: '', to: '' });
});

test('action enter adds typed tags as Saucepan slugs', () => {
    const s = act(make({ tags: ['elf'], _ui: { text: { tags: 'x' } } }),
        { type: 'enter', key: 'tags', value: 'Elf, Slow Burn ,-Body|Horror,, -' });
    assert.deepEqual(s.tags, ['elf', 'slow_burn']);
    assert.deepEqual(s.excludedTags, ['bodyhorror']);
    assert.equal(s._ui.text.tags, '');
    const empty = make();
    assert.equal(act(empty, { type: 'enter', key: 'tags', value: ' , -' }), empty);
});

test('enter stops adding at 20 tags', () => {
    const s = act(make(), { type: 'enter', key: 'tags', value: Array.from({ length: 25 }, (_, i) => `t${i}`).join(',') });
    assert.equal(s.tags.length, 20);
});

test('unknown actions change nothing', () => {
    const s = make();
    assert.equal(act(s, { type: 'author', op: 'toggle' }), s);
    assert.equal(act(s, { type: 'toggle', key: 'fandoms' }), s);
});

test('chips can name tags and fandoms; without names they show slugs and ids', () => {
    const state = make({ tags: ['wlw'], anyTags: [['elf', 'orc']], excludedTags: ['gore'], fandoms: ['bg3'], excludedFandoms: ['ow'] });
    const names = {
        tagLabel: (slug) => slug.toUpperCase(),
        fandomLabel: (id) => ({ bg3: "Baldur's Gate 3", ow: 'Overwatch' })[id],
    };
    assert.deepEqual(saucepanChips(state, names).slice(0, 5).map(c => c.label),
        ['+ WLW', 'Any of ELF or ORC', '− GORE', "+ Baldur's Gate 3", '− Overwatch']);
    assert.deepEqual(saucepanChips(state).slice(0, 5).map(c => c.label), ['+ wlw', 'Any of elf or orc', '− gore', '+ bg3', '− ow']);
    // a resolver with no name for a value falls back to it
    assert.equal(saucepanChips(make({ fandoms: ['x'] }), { fandomLabel: () => undefined })[0].label, '+ x');
});
