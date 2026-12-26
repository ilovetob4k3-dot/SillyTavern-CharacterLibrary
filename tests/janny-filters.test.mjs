// JannyAI's search as one state: what the sheet edits, what a saved search keeps, and the Meilisearch
// query it becomes. The index takes more than the site's own panel offers (any-of tags, tags to
// leave out, dates, permanent tokens, names only, every word), so the sheet offers those too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    JANNY_DEFAULT_STATE, normalizeJannyState, jannyQuery, jannyChips, reduceJanny, jannyTagRows, jannyCount, JANNY_SORTS,
} from '../modules/providers/janny/janny-filters.js';

const today = new Date('2026-12-26T12:00:00Z');
const day = (s) => Date.parse(`${s}T00:00:00Z`) / 1000;

test('the default search: newest first, safe for work, no low-quality cards, 29 tokens and up', () => {
    const q = jannyQuery(JANNY_DEFAULT_STATE, today);
    assert.deepEqual(q, { search: '', filters: ['totalToken >= 29', 'isNsfw = false', 'isLowQuality = false'], sort: ['createdAtStamp:desc'] });
});

test('normalize keeps what it knows and reports what it could not use', () => {
    const { state, dropped } = normalizeJannyState({ sort: 'weird', tags: ['25', 999, '25'], notTags: ['1'], anyTags: [['22', '25'], ['22']], content: 'nsfw', minTokens: '100', _ui: { x: 1 }, extra: 1 });
    assert.equal(state.sort, 'newest');
    assert.deepEqual(state.tags, ['25']);
    assert.deepEqual(state.notTags, ['1']);
    assert.deepEqual(state.anyTags, [['22', '25']], 'a group of one is no group');
    assert.equal(state.content, 'nsfw');
    assert.equal(state.minTokens, 100);
    assert.equal('_ui' in state, false);
    assert.deepEqual(dropped, ['sort', 'tag 999']);
    assert.deepEqual(Object.keys(normalizeJannyState(null).state), Object.keys(JANNY_DEFAULT_STATE));
});

test('tags: must have, must not, and any-of groups', () => {
    const q = jannyQuery({ ...JANNY_DEFAULT_STATE, tags: ['25'], notTags: ['1'], anyTags: [['22', '17']] }, today);
    assert.deepEqual(q.filters.slice(3), ['tagIds = 25', 'NOT tagIds = 1', ['tagIds = 22', 'tagIds = 17']]);
});

test('content, low quality, tokens and permanent tokens', () => {
    const s = { ...JANNY_DEFAULT_STATE, content: 'nsfw', lowQuality: true, minTokens: null, maxTokens: 4000, minPermanent: 500, maxPermanent: 2000 };
    assert.deepEqual(jannyQuery(s, today).filters, ['totalToken <= 4000', 'permanentToken >= 500', 'permanentToken <= 2000', 'isNsfw = true']);
    assert.deepEqual(jannyQuery({ ...JANNY_DEFAULT_STATE, content: 'all' }, today).filters, ['totalToken >= 29', 'isLowQuality = false']);
});

test('created: a preset, or a custom range to the end of its last day', () => {
    assert.deepEqual(jannyQuery({ ...JANNY_DEFAULT_STATE, created: { preset: 'week', from: '', to: '' } }, today).filters.at(-1), `createdAtStamp >= ${day('2026-12-19')}`);
    const custom = jannyQuery({ ...JANNY_DEFAULT_STATE, created: { preset: 'custom', from: '2026-01-01', to: '2026-01-31' } }, today).filters;
    assert.deepEqual(custom.slice(-2), [`createdAtStamp >= ${day('2026-01-01')}`, `createdAtStamp < ${day('2026-02-01')}`]);
});

test('sorts, relevance only with words, and the two search switches', () => {
    const sorts = Object.fromEntries(JANNY_SORTS.map(o => [o.value, jannyQuery({ ...JANNY_DEFAULT_STATE, q: 'x', sort: o.value }, today).sort]));
    assert.deepEqual(sorts, {
        relevant: [], newest: ['createdAtStamp:desc'], oldest: ['createdAtStamp:asc'],
        tokens_desc: ['totalToken:desc'], tokens_asc: ['totalToken:asc'],
        perm_desc: ['permanentToken:desc'], perm_asc: ['permanentToken:asc'],
        name_asc: ['name:asc'], name_desc: ['name:desc'],
    });
    assert.deepEqual(jannyQuery({ ...JANNY_DEFAULT_STATE, sort: 'relevant' }, today).sort, ['createdAtStamp:desc'], 'no words: newest');
    const q = jannyQuery({ ...JANNY_DEFAULT_STATE, q: 'elf queen', nameOnly: true, allWords: true }, today);
    assert.deepEqual([q.search, q.attributesToSearchOn, q.matchingStrategy], ['elf queen', ['name'], 'all']);
});

test('an author search looks for the author’s name', () => {
    assert.equal(jannyQuery({ ...JANNY_DEFAULT_STATE, q: 'elf', author: 'Nyx' }, today).search, 'Nyx');
});

test('typing words switches Latest to Relevant, and clearing them switches back', () => {
    let s = reduceJanny(JANNY_DEFAULT_STATE, { type: 'set', key: 'q', value: 'elf' });
    assert.equal(s.sort, 'relevant');
    s = reduceJanny({ ...s, sort: 'oldest' }, { type: 'set', key: 'q', value: 'elf queen' });
    assert.equal(s.sort, 'oldest', 'a sort picked on purpose stays');
    s = reduceJanny({ ...s, sort: 'relevant' }, { type: 'set', key: 'q', value: '' });
    assert.equal(s.sort, 'newest');
});

test('Enter in the tag box takes tag names, with a minus to leave one out', () => {
    const s = reduceJanny({ ...JANNY_DEFAULT_STATE, _ui: { text: { tags: 'elf, -male' } } }, { type: 'enter', key: 'tags', value: 'elf, -male' });
    assert.deepEqual([s.tags, s.notTags], [['25'], ['1']]);
});

test('the chips name what is in force, the site’s defaults marked as defaults', () => {
    const labels = (s) => jannyChips(s).map(c => [c.label, c.tone]);
    assert.deepEqual(labels(JANNY_DEFAULT_STATE), [
        ['SFW only (default)', 'default'], ['Low quality hidden (default)', 'default'], ['Under 29 tokens hidden (default)', 'default'],
    ]);
    const s = { ...JANNY_DEFAULT_STATE, q: 'elf', author: 'Nyx', tags: ['25'], notTags: ['1'], anyTags: [['22', '17']], content: 'all', lowQuality: true, minTokens: 100, maxTokens: 900, sort: 'oldest', nameOnly: true, hideOwned: true, created: { preset: 'month', from: '', to: '' } };
    assert.deepEqual(labels(s), [
        ['“elf” (names only)', 'neutral'], ['By Nyx', 'include'], ['+ Elf', 'include'], ['Any of Vampire or Monster', 'include'], ['− Male', 'exclude'],
        ['SFW and NSFW', 'neutral'], ['Low quality shown', 'neutral'], ['≥ 100 tokens', 'neutral'], ['≤ 900 tokens', 'neutral'],
        ['Created past month', 'neutral'], ['Oldest', 'neutral'], ['Hide owned', 'neutral'],
    ]);
});

test('tag chips: every tag, those with cards first by how many, the typed text narrowing them', () => {
    const facets = { 25: 900, 22: 1200, 1: 50 };
    const rows = jannyTagRows({ ...JANNY_DEFAULT_STATE, tags: ['25'] }, facets, '');
    assert.deepEqual(rows.slice(0, 3).map(r => [r.slug, r.label, r.count, r.place]), [['22', 'Vampire', 1200, null], ['25', 'Elf', 900, 'inc'], ['1', 'Male', 50, null]]);
    assert.equal(rows.length, 57, "every tag JannyAI lists");
    assert.deepEqual(jannyTagRows(JANNY_DEFAULT_STATE, facets, 'vam').map(r => r.slug), ['22']);
    assert.deepEqual(jannyTagRows(JANNY_DEFAULT_STATE, facets, '-vam').map(r => r.slug), ['22'], 'a minus in front still finds it');
});

test('the real count is the sum of the NSFW facet (totalHits stops at 4000)', () => {
    assert.equal(jannyCount({ totalHits: 4000, facetDistribution: { isNsfw: { true: 120000, false: 99629 } } }), 219629);
    assert.equal(jannyCount({ totalHits: 12 }), 12);
    assert.equal(jannyCount(null), null);
});
