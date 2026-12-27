// Wyvern's search as one state, and the request it becomes: the site's own panel (sort, order, tags,
// token count, rating, has NPCs, verified creator) and what its API takes besides (tags to leave out,
// one card per creator).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    WY_DEFAULT_STATE, WY_SORTS, normalizeWyState, wyParams, wyChips, reduceWy, wyTagRows,
} from '../modules/providers/wyvern/wyvern-filters.js';

const catalogue = [{ tag: 'Female', count: 2369 }, { tag: 'Fantasy', count: 1085 }, { tag: 'AnyPOV', count: 400 }];

test('the default: Top chatted (the whole catalogue; Popular is Wyvern’s ~30-card trending list), SFW only, no auth', () => {
    const r = wyParams(WY_DEFAULT_STATE);
    assert.deepEqual(r.params, { limit: '48', page: '1', sort: 'messages', order: 'DESC', rating: 'none' });
    assert.equal(r.authed, false);
    assert.equal(r.recommended, false);
});

test('tags to have and to leave out go to the server, with the ones hidden in Settings', () => {
    const r = wyParams({ ...WY_DEFAULT_STATE, tags: ['Female', 'Fantasy'], notTags: ['NTR'] }, { alsoExclude: ['ntr', 'Gore'] });
    assert.equal(r.params.tags, 'Female,Fantasy');
    assert.equal(r.params.excludeTags, 'NTR,Gore', 'the same tag in another case is sent once');
});

test('token bounds and the site’s switches, spelled the way the API reads them', () => {
    const r = wyParams({ ...WY_DEFAULT_STATE, minTokens: 1000, maxTokens: 2000, hasNpcs: true, verifiedCreator: true, onePerCreator: true, order: 'asc', sort: 'votes' });
    assert.deepEqual(
        [r.params.minTokens, r.params.maxTokens, r.params.hasNpcs, r.params.verifiedCreator, r.params.onePerCreator, r.params.sort, r.params.order],
        ['1000', '2000', 'true', 'true', 'true', 'votes', 'ASC'],
    );
});

test('rating: shown only with an account; Popular NSFW works without one', () => {
    const at = (content, signedIn, sort = 'popular') => wyParams({ ...WY_DEFAULT_STATE, content, sort }, { signedIn });
    assert.equal(at('all', false).params.rating, 'none', 'no account: SFW whatever the wish');
    assert.equal(at('all', false).authed, false);
    assert.equal('rating' in at('all', true).params, false, 'signed in, all ratings: no rating sent');
    assert.equal(at('all', true).authed, true);
    assert.equal(at('mature', true).params.rating, 'mature');
    assert.equal(at('explicit', true).params.rating, 'explicit');
    assert.equal(at('sfw', true).params.rating, 'none');
    assert.equal(at('sfw', true).authed, false);
    assert.equal('rating' in at('sfw', false, 'nsfw-popular').params, false);
});

test('words: Best match sends no sort; typing picks it and clearing goes back', () => {
    let s = reduceWy(WY_DEFAULT_STATE, { type: 'set', key: 'q', value: 'dragon' });
    assert.equal(s.sort, 'relevance');
    const r = wyParams(s);
    assert.equal(r.params.q, 'dragon');
    assert.equal('sort' in r.params || 'order' in r.params, false);
    s = reduceWy(s, { type: 'set', key: 'q', value: '' });
    assert.equal(s.sort, 'messages');
    assert.equal(normalizeWyState({ sort: 'relevance' }).state.sort, 'messages', 'Best match without words is the default');
});

test('Recommended is its own feed; the sorts are the site’s', () => {
    assert.deepEqual(WY_SORTS.map(s => s.value), ['messages', 'votes', 'created_at', 'popular', 'nsfw-popular', 'recommended', 'relevance']);
    assert.match(WY_SORTS.find(s => s.value === 'popular').label, /about 30/, 'Popular says it is short');
    assert.equal(wyParams({ ...WY_DEFAULT_STATE, sort: 'recommended' }).recommended, true);
});

test('normalize: unknown sort and content are dropped; tags are kept as written, each once', () => {
    const { state, dropped } = normalizeWyState({ sort: 'hot', content: 'spicy', tags: ['Female', 'female', ' Fantasy '], order: 'sideways', view: 'elsewhere' });
    assert.deepEqual(dropped.sort(), ['content', 'order', 'sort', 'view']);
    assert.deepEqual([state.sort, state.content, state.order, state.view], ['messages', 'sfw', 'desc', 'browse']);
    assert.deepEqual(state.tags, ['Female', 'Fantasy']);
});

test('Enter: a catalogue name in any case is that tag; other text is kept as typed', () => {
    const s = reduceWy({ ...WY_DEFAULT_STATE, _ui: { text: { tags: 'female, -Yandere' } } }, { type: 'enter', key: 'tags', value: 'female, -Yandere' }, { catalogue });
    assert.deepEqual([s.tags, s.notTags], [['Female'], ['Yandere']]);
});

test('chips: one per thing set, the rating wish says when it needs an account', () => {
    const st = { ...WY_DEFAULT_STATE, q: 'elf', sort: 'relevance', tags: ['Female'], notTags: ['NTR'], minTokens: 500, hasNpcs: true, content: 'all', order: 'desc' };
    const labels = wyChips(st).map(c => c.label);
    assert.deepEqual(labels, ['“elf”', '+ Female', '− NTR', '≥ 500 tokens', 'Has NPCs', 'Rating: all — log in to see it', 'Best match']);
    assert.ok(wyChips({ ...WY_DEFAULT_STATE, sort: 'popular' }).some(c => c.id === 'sort'), 'Popular is no longer the default, so it shows');
    assert.equal(wyChips(st, { signedIn: true }).find(c => c.id === 'content').label, 'Rating: all');
    assert.deepEqual(wyChips(WY_DEFAULT_STATE).map(c => c.label), ['SFW only (default)']);
    const order = wyChips({ ...WY_DEFAULT_STATE, sort: 'created_at', order: 'asc' }).map(c => c.label);
    assert.deepEqual(order, ['SFW only (default)', 'Recent', 'Oldest first']);
});

test('chips in Following: only what CL checks on the feed', () => {
    const labels = wyChips({ ...WY_DEFAULT_STATE, view: 'following', q: 'elf', tags: ['Female'], hasLorebook: true, hideOwned: true }).map(c => c.label);
    assert.deepEqual(labels, ['Has a lorebook', 'Hide owned']);
});

test('tag rows: most cards first; a kept tag missing from the catalogue still shows to take it off', () => {
    const rows = wyTagRows({ ...WY_DEFAULT_STATE, tags: ['Female'], notTags: ['Yandere'] }, catalogue, '');
    assert.deepEqual(rows.map(r => [r.slug, r.place]), [['Yandere', 'exc'], ['Female', 'inc'], ['Fantasy', null], ['AnyPOV', null]]);
    assert.deepEqual(wyTagRows(WY_DEFAULT_STATE, catalogue, 'FAN').map(r => r.slug), ['Fantasy']);
});
