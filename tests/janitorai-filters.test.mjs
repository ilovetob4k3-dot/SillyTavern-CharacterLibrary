// JanitorAI's search as one state, and the request it becomes: the site's panel (availability, sort,
// messages, tokens, proxy) and what its API takes besides (tags to leave out, creators' own tags).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    JA_DEFAULT_STATE, normalizeJaState, jaFetchOpts, jaChips, reduceJa, jaTagRows, JA_SORTS,
} from '../modules/providers/janitorai/janitorai-filters.js';

const catalogue = [{ id: 1, name: '👨 Male' }, { id: 7, name: 'Elf' }, { id: 9, name: 'Vampire' }];
const tagName = (id) => catalogue.find(t => String(t.id) === String(id))?.name;

test('the default: popular, SFW, no tag or bound', () => {
    assert.deepEqual(jaFetchOpts(JA_DEFAULT_STATE), {
        sort: 'popular', search: '', mode: 'sfw', tagIds: [], excludeTagIds: [], customTags: [], excludeCustomTags: [],
    });
});

test('official tags by id and creators’ own tags by text, each to have or leave out', () => {
    const o = jaFetchOpts({ ...JA_DEFAULT_STATE, tags: ['7', 'c:yandere'], notTags: ['1', 'c:ntr'] }, { alsoExcludeIds: [1, 44] });
    assert.deepEqual([o.tagIds, o.excludeTagIds, o.customTags, o.excludeCustomTags], [[7], [1, 44], ['yandere'], ['ntr']]);
});

test('availability, one bound each for messages and tokens, and the proxy switch', () => {
    const o = jaFetchOpts({ ...JA_DEFAULT_STATE, content: 'nsfw', messages: 500, messagesMode: 'gte', tokens: 2000, tokensMode: 'lte', proxy: true });
    assert.deepEqual([o.mode, o.messages, o.messagesMode, o.tokens, o.tokensMode, o.proxy], ['nsfw', 500, 'gte', 2000, 'lte', true]);
    assert.equal(jaFetchOpts({ ...JA_DEFAULT_STATE, content: 'all' }).mode, 'all');
});

test('sorts include the two the site accepts without showing; words pick Relevance and clearing them goes back', () => {
    assert.deepEqual(JA_SORTS.map(s => s.value), ['popular', 'trending', 'trending24', 'latest', 'created', 'relevance', 'random']);
    let s = reduceJa(JA_DEFAULT_STATE, { type: 'set', key: 'q', value: 'elf' });
    assert.equal(s.sort, 'relevance');
    s = reduceJa(s, { type: 'set', key: 'q', value: '' });
    assert.equal(s.sort, 'popular');
    s = reduceJa({ ...JA_DEFAULT_STATE, sort: 'latest' }, { type: 'set', key: 'q', value: 'elf' });
    assert.equal(s.sort, 'relevance', 'as on the site: a ranked sort over words narrows to what is ranking now');
});

test('Enter: a catalogue name is that tag, anything else a creator’s own tag', () => {
    const s = reduceJa({ ...JA_DEFAULT_STATE, _ui: { text: { tags: 'elf, -Yandere Girl' } } }, { type: 'enter', key: 'tags', value: 'elf, -Yandere Girl' }, { catalogue });
    assert.deepEqual([s.tags, s.notTags], [['7'], ['c:yandere girl']]);
    const male = reduceJa(JA_DEFAULT_STATE, { type: 'enter', key: 'tags', value: 'male' }, { catalogue });
    assert.deepEqual(male.tags, ['1'], 'the emoji in a catalogue name does not get in the way');
});

test('normalize keeps the known and reports the rest', () => {
    const { state, dropped } = normalizeJaState({ sort: 'x', content: 'nsfw', tags: ['7', 7, 'c:Yandere', 'c:', ''], messages: '-3', tokensMode: 'zz', view: 'following' });
    assert.deepEqual([state.sort, state.content, state.tags, state.messages, state.tokensMode, state.view], ['popular', 'nsfw', ['7', 'c:yandere'], null, 'gte', 'following']);
    assert.deepEqual(dropped, ['sort']);
    assert.deepEqual(Object.keys(normalizeJaState(null).state), Object.keys(JA_DEFAULT_STATE));
});

test('chips by name, custom tags marked as such, the default availability marked as default', () => {
    const labels = (s) => jaChips(s, { tagName }).map(c => [c.label, c.tone]);
    assert.deepEqual(labels(JA_DEFAULT_STATE), [['SFW only (default)', 'default']]);
    assert.deepEqual(labels({ ...JA_DEFAULT_STATE, q: 'elf', tags: ['7', 'c:yandere'], notTags: ['1'], content: 'nsfw', messages: 500, tokens: 2000, tokensMode: 'lte', proxy: true, sort: 'latest', hideOwned: true }), [
        ['“elf”', 'neutral'], ['+ Elf', 'include'], ['+ yandere (creators’ tag)', 'include'], ['− 👨 Male', 'exclude'], ['Limited only', 'neutral'],
        ['≥ 500 messages', 'neutral'], ['≤ 2,000 tokens', 'neutral'], ['Proxy allowed', 'neutral'], ['Latest', 'neutral'], ['Hide owned', 'neutral'],
    ]);
    assert.deepEqual(jaChips({ ...JA_DEFAULT_STATE, view: 'following', tags: ['7'], content: 'all', hideOwned: true }, { tagName }).map(c => c.label), ['SFW and NSFW', 'Hide owned'], 'the feed takes no tags or sort');
});

test('tag chips: the catalogue by name, narrowed by typing; creators’ tags in the search show too', () => {
    const rows = jaTagRows({ ...JA_DEFAULT_STATE, tags: ['c:yandere'], notTags: ['9'] }, catalogue, '');
    assert.deepEqual(rows.map(r => [r.slug, r.label, r.place]), [['c:yandere', 'yandere (creators’ tag)', 'inc'], ['7', 'Elf', null], ['1', '👨 Male', null], ['9', 'Vampire', 'exc']]);
    assert.deepEqual(jaTagRows(JA_DEFAULT_STATE, catalogue, 'vamp').map(r => r.slug), ['9']);
});
