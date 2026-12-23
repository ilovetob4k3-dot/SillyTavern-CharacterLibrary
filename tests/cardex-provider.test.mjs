// The cardex provider against cardex's real answers (trimmed copies of live replies for Red Hood,
// red-hood-fe7f2429, a Chub card also on Botbooru), with fetch answering from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();

// GET /api/v1/cards/red-hood-fe7f2429, trimmed to what the provider reads (values as cardex sent them)
const DETAIL = Object.freeze({
    card: {
        slug: 'red-hood-fe7f2429', kind: 'character', path: '/c/red-hood-fe7f2429', nsfw: true, token_budget: 7792,
        first_seen_at: '2026-12-23T03:15:38.957970Z',
        tags: [{ slug: 'game-characters', label: 'game characters' }, { slug: 'fantasy', label: 'fantasy' }, { slug: 'nsfw', label: 'NSFW' }, { slug: 'female', label: 'female' }],
    },
    top: {
        name: { value: 'Red Hood', from: null },
        tagline: null,
        cover: {
            image: {
                url: '/i/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd.png',
                thumb_url: '/t/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd.512.webp?v=1',
                width: 400, height: 375, animated: false,
            },
            from: null,
        },
        creator: { value: 'short_serve_2255', from: 'chub' },
    },
    definition: {
        name: 'Red Hood', creator_notes: 'Artist: @room302_2121',
        first_mes: 'Three sets of squats with a fourteen kilo rifle held overhea',
        description: "{{char}}'s Name/Nickname: Red Hood. Fairy Tale Model 05, Gri",
    },
    files: [{
        kind: 'png_card', is_original: true, current: true,
        url: '/i/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd.png',
        thumb_url: '/t/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd.512.webp?v=1',
        downloads: {
            original: '/api/v1/download/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd?mode=original',
            json: '/api/v1/download/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd?mode=json&tags=4deea892e7d5c57cb338b1d307f6d5a850a42d28cb43df01ec6d37aa55d2e0c7',
            mirrored: '/api/v1/download/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd?mode=mirrored&tags=4deea892e7d5c57cb338b1d307f6d5a850a42d28cb43df01ec6d37aa55d2e0c7',
            self_contained: '/api/v1/download/81a57046b8b9b63278e7afe1d7ee893b92fb9a13b80b71a9c87742171f2f2ccd?mode=self-contained&tags=4deea892e7d5c57cb338b1d307f6d5a850a42d28cb43df01ec6d37aa55d2e0c7',
        },
    }],
    origins: [
        {
            removal: null, source: 'chub', source_label: 'Chub', external_id: 'short_serve_2255/red-hood-5bf4d24afd39',
            path: '/chub/characters/short_serve_2255/red-hood-5bf4d24afd39',
            api_path: '/api/v1/origins/chub/short_serve_2255/red-hood-5bf4d24afd39',
            source_url: 'https://chub.ai/characters/short_serve_2255/red-hood-5bf4d24afd39', card_slug: 'red-hood-fe7f2429',
            stats: { download_count: null },
            versions: [{ slug: 'red-hood-fe7f2429', origin_path: '/chub/characters/short_serve_2255/red-hood-5bf4d24afd39', active_from: '2026-12-23T06:26:59.530347Z', is_current: true }],
        },
        {
            removal: null, source: 'botbooru', source_label: 'Botbooru', external_id: 'character/106650',
            path: '/botbooru/character/106650', api_path: '/api/v1/origins/botbooru/character/106650',
            source_url: 'https://botbooru.com/character/106650', card_slug: 'red-hood-fe7f2429',
            stats: { download_count: 3 },
            versions: [{ slug: 'red-hood-fe7f2429', origin_path: '/botbooru/character/106650', active_from: '2026-12-23T03:15:38.957970Z', is_current: true }],
        },
    ],
    main_origin: { source: 'chub', source_label: 'Chub', path: '/chub/characters/short_serve_2255/red-hood-5bf4d24afd39', uploader: 'short_serve_2255' },
    creator: { kind: 'account', name: 'short_serve_2255', path: '/u/chub/short_serve_2255', source: 'chub' },
    assets: { total: 0 },
});

// GET <the file's json download>, trimmed (extensions as cardex sent them)
const DOWNLOAD = Object.freeze({
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
        name: 'Red Hood', creator: 'short_serve_2255', creator_notes: 'Artist: @room302_2121 ',
        description: "{{char}}'s Name/Nickname: Red Hood. Fairy Tale Model 05, Gri",
        first_mes: 'Three sets of squats with a fourteen kilo rifle held overhea',
        tags: ['game characters', 'fantasy', 'NSFW', 'female', 'dominant', 'nikkegoddessofvictory', 'English', 'origin_chub', 'original_prose', 'short_serve_2255', 'NIKKE'],
        character_version: 'main',
        extensions: {
            cardex: {
                origins: [
                    { created: '2026-12-23T03:01:15Z', current: true, first_seen: '2026-12-23T06:26:59Z', id: 'short_serve_2255/red-hood-5bf4d24afd39', source: 'chub', url: 'https://chub.ai/characters/short_serve_2255/red-hood-5bf4d24afd39' },
                    { created: '2026-12-23T03:11:29Z', current: true, first_seen: '2026-12-23T03:15:38Z', id: 'character/106650', source: 'botbooru', url: 'https://botbooru.com/character/106650' },
                ],
                url: 'https://cardex.zip/chub/characters/short_serve_2255/red-hood-5bf4d24afd39',
                version: 1,
            },
            chub: {
                alt_expressions: {}, background_image: '', custom_css: null, expressions: null, extensions: [],
                full_path: 'short_serve_2255/red-hood-5bf4d24afd39', id: 8386796, preset: null, related_lorebooks: [],
            },
            depth_prompt: { depth: 0, prompt: '' },
        },
    },
});

const API = 'https://cardex.zip/api/v1';
const SLUG = 'red-hood-fe7f2429';
const API_ORIGIN = 'chub/short_serve_2255/red-hood-5bf4d24afd39'; // what /origins takes (origins[].api_path)
const SITE_ORIGIN = 'chub/characters/short_serve_2255/red-hood-5bf4d24afd39'; // the website path, kept by earlier imports
// the smallest PNG ensurePng passes through: signature, IHDR length and type, 400 x 375
const PNG = (() => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, 400);
    new DataView(b.buffer).setUint32(20, 375);
    return b.buffer;
})();

const requests = [];
let routes = [];
const json = (body, status = 200) => ({ status, body });
const notFound = () => json({ error: 'not_found', message: 'not found' }, 404);
// cardex as it answers: the card, its downloads, and /origins only in the api_path form (the website form is 404)
function liveCardex() {
    return [
        [(u) => u === `${API}/cards/${SLUG}`, () => json(structuredClone(DETAIL))],
        [(u) => u === `${API}/origins/${API_ORIGIN}`, () => json(structuredClone(DETAIL))],
        [(u) => u.startsWith(`${API}/download/`) && u.includes('mode=json'), () => json(structuredClone(DOWNLOAD))],
        [(u) => u.startsWith(`${API}/download/`) && u.includes('mode=mirrored'), () => ({ status: 200, bytes: PNG })],
    ];
}
function response({ status = 200, body, bytes }) {
    const text = bytes ? '' : JSON.stringify(body ?? {});
    return {
        ok: status >= 200 && status < 300, status,
        json: async () => JSON.parse(text), text: async () => text, arrayBuffer: async () => bytes ?? new ArrayBuffer(0),
    };
}
// How the network behaves: 'up', or 'down' (every request off the phone fails as fetch fails).
// SillyTavern's /proxy/ answers 404 when its CORS proxy is off, as ST does.
let network = 'up';
let corsProxy = 'off';
globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    requests.push(u);
    if (u.startsWith('/proxy/')) {
        if (corsProxy === 'off') return { ok: false, status: 404, text: async () => 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.' };
        if (network === 'down') return response({ status: 500, body: {} });
        return globalThis.fetch(decodeURIComponent(u.slice('/proxy/'.length)), opts);
    }
    if (network === 'down' && /^https?:/.test(u)) throw new TypeError('Failed to fetch');
    if (u === '/api/characters/import') return response(json({ file_name: 'cardex_red-hood' }));
    for (const [match, reply] of routes) if (match(u)) return response(await reply(u));
    return response(notFound());
};

await import('../modules/core-api.js');
const cardexApi = await import('../modules/providers/cardex/cardex-api.js');
const provider = (await import('../modules/providers/cardex/cardex-provider.js')).default;

// What importFromPng embeds into the PNG: the card the import saved
const embedded = [];
await provider.init({
    embedCharacterDataInPng: (png, card) => { embedded.push(structuredClone(card)); return new Uint8Array(png); },
    getSetting: () => undefined,
    showToast: () => {},
});

function reset(extra = []) {
    requests.length = 0;
    embedded.length = 0;
    routes = [...extra, ...liveCardex()];
    provider.clearCachedLinkNode();
}
const cardexRequests = () => requests.filter(u => u.startsWith(API));

// ── I1: the origin kept at import is the one cardex's origin API takes ──

test('I1: a Chub card\'s origin is kept as cardex\'s origin API takes it, not as the website path', async () => {
    reset();
    const detail = await cardexApi.fetchCardexCard(SLUG);
    assert.equal(detail.origin, API_ORIGIN);

    const result = await provider.importCharacter(SLUG, detail);
    assert.equal(result.success, true, result.error);
    assert.equal(embedded.at(-1).data.extensions.cardexzip.origin, API_ORIGIN);
});

test('I1: the update check and version history of a fresh import reach cardex', async () => {
    reset();
    await provider.importCharacter(SLUG, null);
    const link = provider.getLinkInfo(embedded.at(-1));
    assert.deepEqual([link.id, link.origin], [SLUG, API_ORIGIN]);

    requests.length = 0;
    const remote = await provider.fetchRemoteCard(link);
    assert.ok(remote, 'the batch check would call this card "Removed / Private"');
    assert.equal(remote.data.name, 'Red Hood');
    assert.ok(cardexRequests().includes(`${API}/origins/${API_ORIGIN}`));
    const versions = await provider.fetchVersionList(link);
    assert.deepEqual(versions.map(v => [v.ref, v.message]), [[SLUG, 'Current on cardex']]);
});

test('I1: a link an earlier version stored as chub/characters/<user>/<slug> is asked as chub/<user>/<slug>', async () => {
    reset();
    const link = { id: SLUG, origin: SITE_ORIGIN };
    const remote = await provider.fetchRemoteCard(link);
    assert.ok(remote);
    assert.ok(!cardexRequests().some(u => u.includes('/origins/chub/characters/')), cardexRequests().join('\n'));
    assert.ok(cardexRequests().includes(`${API}/origins/${API_ORIGIN}`));
    assert.equal((await provider.fetchVersionList(link)).length, 1);
});

test('I1: an origin /origins does not know (404) falls back to the linked slug', async () => {
    reset();
    const link = { id: SLUG, origin: 'wyvern/gone-1234' };
    const remote = await provider.fetchRemoteCard(link);
    assert.ok(remote, 'the linked slug still has the card');
    assert.equal(remote.data.name, 'Red Hood');
    assert.ok(cardexRequests().includes(`${API}/origins/wyvern/gone-1234`));
    assert.ok(cardexRequests().includes(`${API}/cards/${SLUG}`));
    const versions = await provider.fetchVersionList(link);
    assert.deepEqual(versions.map(v => v.ref), [SLUG]);
});

test('I1: a card downloaded from cardex.zip is linked through the origin id its own extensions.cardex names', async () => {
    reset();
    // a download whose Chub namespace was taken off, so cardex is the one to link it
    const card = structuredClone(DOWNLOAD);
    delete card.data.extensions.chub;
    const out = await provider.enrichLocalImport(card, 'Red Hood.json');
    assert.ok(out, cardexRequests().join('\n'));
    assert.equal(out.providerInfo.charId, SLUG);
    assert.equal(card.data.extensions.cardexzip.origin, API_ORIGIN);
    assert.ok(!cardexRequests().some(u => u.includes('/origins/chub/characters/')));
});

// ── M4: a network failure is called a network failure ──

function offline(t, onLine) {
    network = 'down';
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { onLine }, configurable: true, writable: true });
    t.after(() => {
        network = 'up';
        Object.defineProperty(globalThis, 'navigator', before);
    });
}

test('M4: with the phone offline, a search says the network failed and does not send the user to config.yaml', async (t) => {
    reset();
    offline(t, false);
    await assert.rejects(cardexApi.searchCardex({ q: 'elf' }, 1), (err) => {
        assert.match(err.message, /network|connection/i);
        assert.doesNotMatch(err.message, /config\.yaml|CORS proxy|enableCorsProxy/i);
        return true;
    });
    assert.ok(!requests.some(u => u.startsWith('/proxy/')), 'no proxy try while offline');
});

test('M4: a failed request with the proxy off leads with the network, not with editing the config', async (t) => {
    reset();
    offline(t, true); // the phone thinks it is online (wifi without internet)
    await assert.rejects(cardexApi.fetchCardexCard(SLUG), (err) => {
        assert.match(err.message, /^Could not reach cardex\.zip/);
        assert.match(err.message, /network/i);
        return true;
    });
});

// ── M5: downloads come from cardex.zip only ──

test('M5: download and picture URLs off cardex.zip are neither fetched nor sent through the proxy', async (t) => {
    corsProxy = 'on';
    t.after(() => { corsProxy = 'off'; });
    const foreign = structuredClone(DETAIL);
    foreign.card.slug = 'elsewhere-1234';
    foreign.files[0].downloads.json = 'https://evil.example/card.json';
    foreign.files[0].downloads.mirrored = 'https://evil.example/card.png';
    foreign.top.cover.image.url = 'https://evil.example/cover.png';
    foreign.top.cover.image.thumb_url = '//evil.example/thumb.webp';
    reset([[(u) => u === `${API}/cards/elsewhere-1234`, () => json(structuredClone(foreign))]]);
    const offSite = () => requests.map(u => u.startsWith('/proxy/') ? decodeURIComponent(u.slice(7)) : u).filter(u => !u.startsWith(API) && u !== '/api/characters/import');

    const detail = await cardexApi.fetchCardexCard('elsewhere-1234');
    assert.equal(detail.jsonUrl, null);
    assert.equal(detail.pngUrl, null);
    assert.equal(await cardexApi.downloadCardexPicture(detail), null);
    // a detail put together elsewhere is checked again where it is fetched
    await assert.rejects(cardexApi.downloadCardexJson({ ...detail, jsonUrl: 'https://evil.example/card.json' }), /cardex/);
    assert.equal(await cardexApi.downloadCardexPicture({ ...detail, pngUrl: 'https://evil.example/card.png' }), null);
    const result = await provider.importCharacter('elsewhere-1234', null);
    assert.equal(result.success, false);
    assert.deepEqual(offSite(), []);
});

test('M5: cardex.zip\'s own absolute URLs are still used', async () => {
    const own = structuredClone(DETAIL);
    own.files[0].downloads.json = `https://cardex.zip${DETAIL.files[0].downloads.json}`;
    reset([[(u) => u === `${API}/cards/${SLUG}`, () => json(structuredClone(own))]]);
    const detail = await cardexApi.fetchCardexCard(SLUG);
    assert.equal(detail.jsonUrl, own.files[0].downloads.json);
    assert.equal(detail.pngUrl, `https://cardex.zip${DETAIL.files[0].downloads.mirrored}`);
    assert.equal((await cardexApi.downloadCardexJson(detail)).data.name, 'Red Hood');
});

// ── M6: another site's namespace on the card is kept, out of the way ──

test('M6: the card\'s Chub namespace is kept under the cardex link, where it does not link the card to Chub', async () => {
    reset();
    const result = await provider.importCharacter(SLUG, null);
    assert.equal(result.success, true, result.error);
    const saved = embedded.at(-1);
    assert.equal(saved.data.extensions.chub, undefined, 'CL would link the import to Chub');
    assert.deepEqual(saved.data.extensions.cardexzip.foreign, { chub: DOWNLOAD.data.extensions.chub });
    assert.deepEqual(saved.data.extensions.cardex, DOWNLOAD.data.extensions.cardex);
    assert.equal(provider.getLinkInfo(saved).id, SLUG);

    // the update check reads the remote card the same way, so the namespace is no difference
    const remote = await provider.fetchRemoteCard(provider.getLinkInfo(saved));
    assert.equal(remote.data.extensions.chub, undefined);
    assert.deepEqual(remote.data.extensions.cardexzip.foreign, { chub: DOWNLOAD.data.extensions.chub });

    // relinking keeps it, and so does unlinking
    const char = structuredClone(saved);
    provider.setLinkInfo(char, { id: SLUG, origin: API_ORIGIN });
    assert.deepEqual(char.data.extensions.cardexzip.foreign, { chub: DOWNLOAD.data.extensions.chub });
    provider.setLinkInfo(char, null);
    assert.equal(provider.getLinkInfo(char), null);
    assert.deepEqual(char.data.extensions.cardexzip, { foreign: { chub: DOWNLOAD.data.extensions.chub } });
});
