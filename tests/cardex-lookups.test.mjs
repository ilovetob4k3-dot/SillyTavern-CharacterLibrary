import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();
const requests = [];
let reply = {};
globalThis.fetch = async (url, opts) => {
    requests.push({ url: String(url), signal: opts?.signal });
    return { ok: true, status: 200, json: async () => reply, text: async () => JSON.stringify(reply) };
};
await import('../modules/core-api.js');
const {
    searchCardex, cardexSearchPageUrl, fetchCardexTags, fetchCardexAuthors, fetchCardexCount, normalizeCardexItem, fetchCardexCard,
} = await import('../modules/providers/cardex/cardex-api.js');
const { CARDEX_DEFAULT_STATE } = await import('../modules/providers/cardex/cardex-filters.js');

const API = 'https://cardex.zip/api/v1';
const state = (patch) => ({ ...CARDEX_DEFAULT_STATE, ...patch });
async function sent(body, call) {
    reply = body;
    requests.length = 0;
    const result = await call();
    return { result, urls: requests.map(r => r.url), signals: requests.map(r => r.signal) };
}

test('search is built from a v2 state', async () => {
    const x = state({ q: 'elf', authors: ['chub/Anonymous'], minTokens: 0, hasCover: false });
    const { urls } = await sent({ items: [] }, () => searchCardex(x, 2));
    assert.deepEqual(urls, [`${API}/search?author=chub/Anonymous&has_cover=false&min_tokens=0&page=2&q=elf&sort=newest`]);
    assert.equal(cardexSearchPageUrl(x), 'https://cardex.zip/search?author=chub/Anonymous&has_cover=false&min_tokens=0&q=elf&sort=newest');
});

test('search still takes a v1 search object', async () => {
    const v1 = { q: '', sort: 'relevance', tags: ['knight'], anyTags: [['elf', 'fairy']], kind: 'both', excludeForks: true, author: '' };
    const { urls } = await sent({ items: [] }, () => searchCardex(v1, 1));
    assert.deepEqual(urls, [`${API}/search?any_tags=elf|fairy&exclude_forks=true&sort=newest&tags=knight`]);
});

test('a semantic search has no page past 10', async () => {
    const semantic = state({ q: 'elf', mode: 'semantic' });
    const body = { items: [], has_more: true };
    assert.equal((await sent(body, () => searchCardex(semantic, 9))).result.hasMore, true);
    assert.equal((await sent(body, () => searchCardex(semantic, 10))).result.hasMore, false);
    assert.equal((await sent(body, () => searchCardex(state({ q: 'elf' }), 10))).result.hasMore, true);
});

test('tag matches: query, cursor and mapping', async () => {
    const body = {
        q: 'knig', page: 1, pages: 1, total: 50, next: 'eyJ2Ijox',
        tags: [
            { slug: 'girl', label: 'girl', card_count: 37511, via_alias: true, match_kind: 'split', matched_label: 'knightgirl' },
            { slug: 'knight', label: 'knight', card_count: 4506, match_kind: 'direct' },
        ],
    };
    const signal = new AbortController().signal;
    const first = await sent(body, () => fetchCardexTags({ q: 'knig', signal }));
    assert.deepEqual(first.urls, [`${API}/tags?q=knig&limit=50`]);
    assert.deepEqual(first.signals, [signal]);
    assert.deepEqual(first.result, {
        tags: [
            { slug: 'girl', label: 'girl', count: 37511, matched: 'knightgirl', matchKind: 'split' },
            { slug: 'knight', label: 'knight', count: 4506, matched: null, matchKind: 'direct' },
        ],
        next: 'eyJ2Ijox',
    });
    const more = await sent({ tags: [], next: null }, () => fetchCardexTags({ q: 'a&b c', cursor: 'x=y' }));
    assert.deepEqual(more.urls, [`${API}/tags?q=a%26b%20c&limit=50&cursor=x%3Dy`]);
    assert.equal(more.result.next, null);
});

test('most-used tags page by number', async () => {
    const page = (n) => ({ q: null, tags: [], page: n, pages: 199, total: 39674, next: null });
    const first = await sent(page(1), () => fetchCardexTags());
    assert.deepEqual(first.urls, [`${API}/tags`]);
    assert.equal(first.result.next, 2);
    const second = await sent(page(2), () => fetchCardexTags({ cursor: 2 }));
    assert.deepEqual(second.urls, [`${API}/tags?page=2`]);
    assert.equal(second.result.next, 3);
    assert.equal((await sent(page(199), () => fetchCardexTags({ cursor: 199 }))).result.next, null);
});

test('authors: query, cursor and mapping', async () => {
    const body = { authors: [{ source: 'chub', handle: 'Anonymous', display_name: 'Anonymous', card_count: 63222 }], next: 'eyJ2' };
    const signal = new AbortController().signal;
    const first = await sent(body, () => fetchCardexAuthors({ q: 'anon', signal }));
    assert.deepEqual(first.urls, [`${API}/search/authors?q=anon&limit=50`]);
    assert.deepEqual(first.signals, [signal]);
    assert.deepEqual(first.result, {
        authors: [{ id: 'chub/Anonymous', name: 'Anonymous', source: 'chub', count: 63222 }],
        next: 'eyJ2',
    });
    assert.deepEqual((await sent(body, () => fetchCardexAuthors())).urls, [`${API}/search/authors?limit=50`]);
    assert.deepEqual((await sent(body, () => fetchCardexAuthors({ cursor: 'eyJ2' }))).urls, [`${API}/search/authors?limit=50&cursor=eyJ2`]);
});

test('count: the search without its page', async () => {
    const body = { total: 15119, capped: false, cap: 100000, pages: 417, timed_out: false };
    const signal = new AbortController().signal;
    const out = await sent(body, () => fetchCardexCount(state({ q: 'knight', tags: ['fantasy'] }), { signal }));
    assert.deepEqual(out.urls, [`${API}/search/count?q=knight&sort=newest&tags=fantasy`]);
    assert.deepEqual(out.signals, [signal]);
    assert.deepEqual(out.result, { total: 15119, capped: false, timedOut: false, pages: 417 });
});

test('count: a count cardex ran out of time on says so (M9)', async () => {
    const { result } = await sent({ total: 812, capped: false, pages: 34, timed_out: true }, () => fetchCardexCount(state({ q: 'x' })));
    assert.equal(result.timedOut, true);
});

test('an item carries the author handle', () => {
    assert.equal(normalizeCardexItem({ slug: 'a-1', creator: { name: 'n', source: 'risuai', handle: 'h' } }).authorHandle, 'h');
    assert.equal(normalizeCardexItem({ slug: 'a-1' }).authorHandle, '');
});

test('a search by one author carries that author\'s display name (M7)', async () => {
    const { result } = await sent({ items: [], author: { source: 'chub', handle: '8466', display_name: 'Yvh' } },
        () => searchCardex(state({ authors: ['chub/8466'] }), 1));
    assert.deepEqual(result.author, { id: 'chub/8466', name: 'Yvh' });
    const none = await sent({ items: [], author: null }, () => searchCardex(state({}), 1));
    assert.equal(none.result.author, null);
});

test('a card page names its creator\'s account from the creator path, so the preview can filter by it (M7)', async () => {
    const detail = (creator) => ({ card: { slug: 'urumi-a1', kind: 'character', tags: [] }, top: { name: { value: 'Urumi' } }, creator, files: [], origins: [] });
    const { result } = await sent(detail({ kind: 'account', name: 'Khandorr', path: '/u/chub/Khandorr', source: 'chub' }), () => fetchCardexCard('urumi-a1'));
    assert.equal(result.authorHandle, 'Khandorr');
    assert.equal(result.authorSource, 'chub');
    const odd = await sent(detail({ kind: 'account', name: 'A B', path: '/u/risuai/a%20b', source: 'risuai' }), () => fetchCardexCard('urumi-a1'));
    assert.equal(odd.result.authorHandle, 'a b');
    const unnamed = await sent(detail({ kind: 'name', name: 'Someone', path: null, source: null }), () => fetchCardexCard('urumi-a1'));
    assert.equal(unnamed.result.authorHandle, '');
});

test('grid and preview pictures come from cardex.zip only, like downloads', async () => {
    const row = normalizeCardexItem({ slug: 'a-1', thumbnail_url: '/t/abc.512.webp?v=1', image_url: 'https://elsewhere.example/i.png' });
    assert.equal(row.thumb, 'https://cardex.zip/t/abc.512.webp?v=1');
    assert.equal(row.image, null);
    const { result } = await sent({ card: { slug: 'a-1', kind: 'character', tags: [] }, top: { name: { value: 'A' }, cover: { image: { url: '//tracker.example/p.png', thumb_url: '/t/x.webp' } } }, files: [], origins: [] },
        () => fetchCardexCard('a-1'));
    assert.equal(result.image, null);
    assert.equal(result.thumb, 'https://cardex.zip/t/x.webp');
});
