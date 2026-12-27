import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { dataJson, promise } from './helpers/sveltekit-pack.mjs';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();
await import('../modules/core-api.js'); // first, as in the app: the provider modules import each other in a circle
const api = await import('../modules/providers/chartavern/chartavern-api.js');

let calls;
let answer;
const respond = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/sveltekit-data' } });
/** Stands in for CoreAPI.apiRequest: cl-helper is there and proxies to CharacterTavern. */
const apiRequest = async (path) => {
    calls.push(path);
    if (path.endsWith('/health')) return new Response('{"ok":true}');
    return answer(path);
};
const lastUrl = () => new URL(calls.at(-1).replace(/^.*\/ct-proxy/, ''), 'https://character-tavern.com');
beforeEach(() => { calls = []; answer = () => respond('{}', 500); });

const HIT = { id: 'CT_1', name: 'Shy Cousin', path: 'someone/shy_cousin', tagline: 'A tagline', author: 'someone', contentWarnings: [], permanentTokens: 1234 };
const page = (over = {}) => dataJson(['skip', 'skip', {
    searchResults: { hits: [HIT, { ...HIT, id: 'CT_2', path: 'other/x', author: 'other', contentWarnings: ['Violence'] }], hitsPerPage: 30, page: 1, totalHits: 82, totalPages: 3, hiddenByPrefs: false, ...over },
    sort: 'popular',
}]);

test('a search asks the page the site itself reads, with every filter', async () => {
    answer = () => respond(page());
    const data = await api.searchCards({
        query: 'elf queen', sort: 'most_likes', page: 2, tags: 'female,elf', excludeTags: 'male',
        minimumTokens: 500, maximumTokens: 4000, hasLorebook: true, isOC: true,
    }, apiRequest);
    const u = lastUrl();
    assert.equal(u.pathname, '/search/cards/__data.json');
    assert.deepEqual(Object.fromEntries(u.searchParams), {
        'x-sveltekit-invalidated': '001', query: 'elf queen', sort: 'most_liked', page: '2', tags: 'female,elf',
        exclude_tags: 'male', minimum_tokens: '500', maximum_tokens: '4000', hasLorebook: 'true', isOC: 'true',
    });
    assert.equal(data.totalHits, 82);
    assert.equal(data.totalPages, 3);
    assert.equal(data.hits[0].path, 'someone/shy_cousin');
    assert.equal(data.hits[0].totalTokens, 1234);
    assert.equal(data.hits[0].isNSFW, false);
    assert.equal(data.hits[1].isNSFW, true);
});

test('the sorts the site dropped or renamed still find their list', async () => {
    answer = () => respond(page());
    for (const [ours, theirs] of [['most_popular', 'popular'], ['trending', 'new_noteworthy'], ['newest', 'newest'], ['oldest', 'best'], ['hidden_gems', 'hidden_gems'], ['nonsense', 'best']]) {
        await api.searchCards({ sort: ours }, apiRequest);
        assert.equal(lastUrl().searchParams.get('sort'), theirs, ours);
    }
});

test('SFW only leaves out the nsfw tag, on top of the chosen excludes', async () => {
    answer = () => respond(page());
    await api.searchCards({ excludeTags: 'male', nsfw: false }, apiRequest);
    assert.equal(lastUrl().searchParams.get('exclude_tags'), 'male,nsfw');
});

test('a page past the last one is an empty result, any other refusal is an error', async () => {
    answer = () => respond(dataJson(['skip', 'skip', { error: { status: 404, message: 'Catalog page not found' } }]));
    assert.deepEqual((await api.searchCards({ page: 99 }, apiRequest)).hits, []);
    await assert.rejects(api.searchCards({ page: 1 }, apiRequest), /Catalog page not found/);
    answer = () => respond('<html>maintenance</html>');
    await assert.rejects(api.searchCards({}, apiRequest), /CharacterTavern/);
});

const CHARACTER = { id: 'CT_1', name: 'Shy Cousin', inChatName: 'Elara ', path: 'someone/shy_cousin', tagline: 'T', description: 'notes', definition_character_description: 'def', definition_first_message: 'hi', tokenTotal: 900, isOC: true };
const detail = (over = {}, chunks = { 1: ['second hello', ''], 2: { follows: [] }, 3: { id: 5, name: 'World', description: null, scanDepth: 8, entries: [{ id: 1, name: 'City', keys: ['city', 'town'], content: 'A city.', constant: false, enabled: true, insertionOrder: 10 }, { id: 2, name: '', keys: 'law, rule', content: 'Law.', constant: true, enabled: false, insertionOrder: 20 }] } }) => dataJson(['skip', 'skip', {
    character: CHARACTER, authorUserId: 'u1', tags: ['female', 'shy'], contentWarnings: [], likesData: { likeCount: 7, dislikeCount: 1 },
    alternativeGreetings: promise(1), follows: promise(2), lorebook: promise(3), ...over,
}], chunks);

test('a card comes with its tags, likes, other greetings and lorebook', async () => {
    answer = () => respond(detail());
    const { card, ownerCTId } = await api.fetchCharacterDetail('someone', 'shy cousin', apiRequest);
    assert.equal(lastUrl().pathname, '/character/someone/shy%20cousin/__data.json');
    assert.equal(ownerCTId, 'u1');
    assert.equal(card.definition_first_message, 'hi');
    assert.deepEqual(card.tags, ['female', 'shy']);
    assert.equal(card.likes, 7);
    assert.deepEqual(card.alternateGreetings, ['second hello']);
    assert.equal(card.characterBook.name, 'World');
    assert.equal(card.characterBook.scan_depth, 8);
    assert.deepEqual(card.characterBook.entries, [
        { id: 1, keys: ['city', 'town'], secondary_keys: [], comment: 'City', name: 'City', content: 'A city.', constant: false, selective: false, enabled: true, insertion_order: 10, extensions: {} },
        { id: 2, keys: ['law', 'rule'], secondary_keys: [], comment: '', name: '', content: 'Law.', constant: true, selective: false, enabled: false, insertion_order: 20, extensions: {} },
    ]);
});

test('a card without a lorebook, or whose late parts never came, still opens', async () => {
    answer = () => respond(detail({ lorebook: null }, { 1: [] }));
    const a = (await api.fetchCharacterDetail('someone', 'x', apiRequest)).card;
    assert.equal(a.characterBook, null);
    answer = () => respond(detail({}, {}));
    const b = (await api.fetchCharacterDetail('someone', 'x', apiRequest)).card;
    assert.deepEqual([b.alternateGreetings, b.characterBook], [[], null]);
});

test('a deleted card is an error that says so', async () => {
    answer = () => respond(dataJson(['skip', 'skip', { error: { status: 404, message: 'Not found' } }]));
    await assert.rejects(api.fetchCharacterDetail('someone', 'gone', apiRequest), /404/);
});

test('the tag list is the whole catalogue with counts', async () => {
    answer = () => respond(dataJson(['skip', { tagCatalogue: promise(1) }, 'skip'], { 1: { tags: [{ value: 'female', count: 2446 }, { value: 'elf', count: 82 }], unavailable: false } }));
    assert.deepEqual(await api.fetchTopTags(apiRequest), [{ tag: 'female', count: 2446 }, { tag: 'elf', count: 82 }]);
    assert.equal(lastUrl().searchParams.get('x-sveltekit-invalidated'), '010');
});

test('a creator’s cards come from the creator’s own page', async () => {
    answer = () => respond(dataJson(['skip', { cards: [{ id: 'CT_9', name: 'N', path: 'someone/n', tagline: 't', tokenTotal: 55, warnings: ['x'] }], pages: 2, matches: 40, stats: { cards: 40 } }]));
    const data = await api.fetchAuthorCards('some one', { page: 2 }, apiRequest);
    const u = lastUrl();
    assert.equal(u.pathname, '/author/some%20one/__data.json');
    assert.equal(u.searchParams.get('page'), '2');
    assert.equal(data.totalPages, 2);
    assert.deepEqual(data.hits.map(h => [h.path, h.author, h.totalTokens, h.isNSFW]), [['someone/n', 'some one', 55, true]]);
});

test('creator names are looked up with the site’s suggestions', async () => {
    answer = () => new Response(JSON.stringify({ characters: [], creators: [{ username: 'someone', displayName: 'Some One' }] }));
    assert.deepEqual(await api.searchCreators('some', apiRequest), [{ username: 'someone', displayName: 'Some One' }]);
    assert.equal(lastUrl().searchParams.get('mode'), 'creator');
});

test('a cl-helper from before the redesign refuses the new addresses: ask directly, and say so', async () => {
    answer = () => new Response('{"error":"Proxy path not allowed"}', { status: 403 });
    const real = globalThis.fetch;
    const direct = [];
    globalThis.fetch = async (u) => { direct.push(String(u)); return respond(page()); };
    try {
        assert.equal(api.ctHelperTooOld(), false);
        const data = await api.searchCards({ query: 'x' }, apiRequest);
        assert.equal(data.hits.length, 2);
        assert.match(direct[0], /character-tavern\.com\/search\/cards\/__data\.json/);
        assert.equal(api.ctHelperTooOld(), true);
    } finally { globalThis.fetch = real; }
});
