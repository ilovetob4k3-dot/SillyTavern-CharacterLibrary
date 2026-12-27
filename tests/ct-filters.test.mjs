// CharacterTavern's search as one state, and the request it becomes (the site's own filters: sort,
// tags to have and to leave out, length presets or exact tokens, lorebook, original characters).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CT_DEFAULT_STATE, normalizeCtState, ctSearchOpts, ctChips, reduceCt, ctTagRows, ctLengthOf, CT_LENGTHS,
} from '../modules/providers/chartavern/ct-filters.js';

test('the default search asks for the most popular, nothing else', () => {
    assert.deepEqual(ctSearchOpts(CT_DEFAULT_STATE, { nsfw: false }), { query: '', sort: 'popular', nsfw: false });
});

test('tags, length, lorebook and original characters become the site’s parameters', () => {
    const s = { ...CT_DEFAULT_STATE, q: 'elf', tags: ['fantasy', 'female'], notTags: ['gore'], minTokens: 1000, maxTokens: 2000, hasLorebook: true, isOC: true, sort: 'newest' };
    assert.deepEqual(ctSearchOpts(s, { nsfw: true, alsoExclude: ['vore', 'gore'] }), {
        query: 'elf', sort: 'newest', nsfw: true, tags: 'fantasy,female', excludeTags: 'gore,vore',
        minimumTokens: 1000, maximumTokens: 2000, hasLorebook: true, isOC: true,
    });
});

test('length presets as on the site, and what a pair of numbers reads as', () => {
    assert.deepEqual(CT_LENGTHS.map(l => l.value), ['any', 'tiny', 'small', 'medium', 'large', 'huge', 'custom']);
    let s = reduceCt(CT_DEFAULT_STATE, { type: 'set', key: 'length', value: 'medium' });
    assert.deepEqual([s.minTokens, s.maxTokens, ctLengthOf(s)], [1000, 2000, 'medium']);
    s = reduceCt(s, { type: 'set', key: 'length', value: 'huge' });
    assert.deepEqual([s.minTokens, s.maxTokens], [4000, null]);
    s = reduceCt(s, { type: 'set', key: 'maxTokens', value: 9000 });
    assert.equal(ctLengthOf(s), 'custom');
    s = reduceCt(s, { type: 'set', key: 'length', value: 'any' });
    assert.deepEqual([s.minTokens, s.maxTokens, ctLengthOf(s)], [null, null, 'any']);
    assert.equal('length' in s, false, 'the preset is read from the numbers, not stored');
});

test('normalize keeps the known, translates old sort names, and reports the rest', () => {
    const { state, dropped } = normalizeCtState({ sort: 'most_popular', tags: ['A', 'a', ''], notTags: ['b'], minTokens: '-4', nsfw: true, bogus: 1 });
    assert.equal(state.sort, 'popular');
    assert.deepEqual(state.tags, ['a']);
    assert.deepEqual(state.notTags, ['b']);
    assert.equal(state.minTokens, null);
    assert.equal(state.nsfw, true);
    assert.deepEqual(dropped, []);
    assert.deepEqual(normalizeCtState({ sort: 'nope' }).dropped, ['sort']);
    assert.deepEqual(Object.keys(normalizeCtState(undefined).state), Object.keys(CT_DEFAULT_STATE));
});

test('chips: what is in force; NSFW says when it waits for a sign-in', () => {
    const labels = (s, o) => ctChips(s, o).map(c => [c.label, c.tone]);
    assert.deepEqual(labels(CT_DEFAULT_STATE, { signedIn: false }), [['SFW only (default)', 'default']]);
    const s = { ...CT_DEFAULT_STATE, q: 'elf', author: 'Ann', tags: ['fantasy'], notTags: ['gore'], minTokens: 1000, maxTokens: 2000, hasLorebook: true, isOC: true, nsfw: true, sort: 'newest', hideOwned: true };
    assert.deepEqual(labels(s, { signedIn: false }), [
        ['“elf”', 'neutral'], ['By Ann', 'include'], ['+ fantasy', 'include'], ['− gore', 'exclude'], ['Medium (1K–2K tokens)', 'neutral'],
        ['Has a lorebook', 'neutral'], ['Original characters', 'neutral'], ['NSFW: sign in to see it', 'neutral'], ['Newest', 'neutral'], ['Hide owned', 'neutral'],
    ]);
    assert.equal(ctChips({ ...CT_DEFAULT_STATE, nsfw: true }, { signedIn: true })[0].label, 'NSFW shown');
    assert.equal(ctChips({ ...CT_DEFAULT_STATE, minTokens: 300 }, {}).find(c => c.id === 'length').label, '≥ 300 tokens');
});

test('tag chips: the site’s catalogue by count, typed text narrowing it; Enter takes any tag as typed', () => {
    const catalogue = [{ tag: 'female', count: 900 }, { tag: 'fantasy', count: 1200 }, { tag: 'elf', count: 50 }];
    assert.deepEqual(ctTagRows({ ...CT_DEFAULT_STATE, notTags: ['elf'] }, catalogue, '').map(r => [r.slug, r.count, r.place]), [['fantasy', 1200, null], ['female', 900, null], ['elf', 50, 'exc']]);
    assert.deepEqual(ctTagRows(CT_DEFAULT_STATE, catalogue, '-fa').map(r => r.slug), ['fantasy']);
    const s = reduceCt({ ...CT_DEFAULT_STATE, _ui: { text: { tags: 'Monster Girl, -gore' } } }, { type: 'enter', key: 'tags', value: 'Monster Girl, -gore' });
    assert.deepEqual([s.tags, s.notTags], [['monster girl'], ['gore']]);
});
