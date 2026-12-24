// SPDX-License-Identifier: MIT

// cardex.zip: its endpoints and shapes. The API (search, cards, origins, downloads) answers any origin
// (Access-Control-Allow-Origin: *), so the page reads it directly. Its picture files (/i/, /t/) send no
// such header, so the cover comes from the "mirrored" download instead, a card PNG with the picture.
//
// CL's shared fetchWithProxy is not used: one blocked request there marks the whole site as needing
// SillyTavern's proxy for the rest of the session, which breaks cardex when that proxy is off.
import { readJsonClassified, proxyEncode } from '../provider-utils.js';
// cardex-filters.js imports from here too, so its exports are used only inside functions
import { normalizeCardexState, cardexParams as stateParams } from './cardex-filters.js';

export const CARDEX_SITE = 'https://cardex.zip';
const API = `${CARDEX_SITE}/api/v1`;

// the sites cardex archives, in its own order (sources-*.js / the search schema)
export const CARDEX_SOURCES = Object.freeze([
    { value: 'chub', label: 'Chub' },
    { value: 'janitorai', label: 'JanitorAI' },
    { value: 'botbooru', label: 'Botbooru' },
    { value: 'risuai', label: 'RisuAI' },
    { value: 'wyvern', label: 'Wyvern' },
    { value: 'char_tavern', label: 'Character Tavern' },
    { value: 'pygmalion', label: 'Pygmalion' },
    { value: 'crushon', label: 'CrushOn' },
    { value: 'caveduck', label: 'Caveduck' },
    { value: 'pephop', label: 'PepHop' },
    { value: 'venusai', label: 'VenusAI' },
    { value: 'backyard', label: 'Backyard' },
    { value: 'catbox', label: 'Catbox' },
    { value: 'booru', label: 'Booru' },
    { value: 'webring', label: 'Webring' },
    { value: 'nyaime', label: 'Nyaime' },
    { value: 'aicc', label: 'AICC' },
    { value: 'generic', label: 'Other' },
]);
const SOURCE_VALUES = new Set(CARDEX_SOURCES.map(s => s.value));

export const CARDEX_SORTS = Object.freeze([
    { value: 'relevance', label: 'Relevance' },
    { value: 'newest', label: 'Newest Added' },
    { value: 'oldest', label: 'Oldest Added' },
    { value: 'created_desc', label: 'Newest Created' },
    { value: 'created_asc', label: 'Oldest Created' },
    { value: 'popular', label: 'Most Popular' },
    { value: 'name', label: 'Name A–Z' },
    { value: 'name_desc', label: 'Name Z–A' },
    { value: 'tokens_desc', label: 'Most Tokens' },
    { value: 'tokens_asc', label: 'Fewest Tokens' },
]);

export const CARDEX_KINDS = Object.freeze([
    { value: 'both', label: 'Characters & lorebooks' },
    { value: 'character', label: 'Characters' },
    { value: 'character_lorebook', label: 'Characters with a lorebook' },
    { value: 'lorebook', label: 'Lorebooks' },
]);

export const CARDEX_NSFW = Object.freeze([
    { value: 'include', label: 'SFW + NSFW' },
    { value: 'exclude', label: 'SFW only' },
    { value: 'only', label: 'NSFW only' },
]);

/** Why a lorebook is not imported (CL imports characters; cardex offers the lorebook as a download). */
export const CARDEX_LOREBOOK_REFUSAL = 'This is a lorebook, not a character: CL imports characters only. Open it on cardex to download it.';

// cardex refuses pages past 417 (24 a page, so about ten thousand results)
export const CARDEX_PAGE_SIZE = 24;
const CARDEX_MAX_PAGE = 417;
const CARDEX_MAX_SEMANTIC_PAGE = 10;
const LOOKUP_LIMIT = 50;

// a tag as cardex keys it: lowercase, spaces as hyphens
export function cardexTagSlug(text) {
    return String(text ?? '').trim().toLowerCase().replace(/\s+/g, '-');
}

// cardex's own query-string writer: keys sorted, lists joined by ",", any-of groups by "|"
export function encodeValue(v) {
    return encodeURIComponent(v).replace(/%2C/gi, ',').replace(/%7C/gi, '|');
}

/** The same search on the website, for "Open on cardex" and for sharing. Takes a v2 state or a v1 search. */
export function cardexSearchPageUrl(search) {
    const qs = stateParams(normalizeCardexState(search).state, 1);
    return `${CARDEX_SITE}/search${qs ? `?${qs}` : ''}`;
}

export function cardexAbsolute(path) {
    if (!path) return null;
    try { return new URL(path, CARDEX_SITE).href; } catch { return null; }
}

// cardex serves its downloads and pictures from its own site, as paths on cardex.zip
const CARDEX_HOSTS = new Set(['cardex.zip', 'www.cardex.zip']);

/** Whether a URL is on cardex.zip itself (https), the only place its downloads come from. */
export function isCardexUrl(url) {
    try {
        const u = new URL(String(url));
        return u.protocol === 'https:' && CARDEX_HOSTS.has(u.hostname.toLowerCase()) && !u.username && !u.password;
    } catch {
        return false;
    }
}

/** A download or picture path from cardex's answer, as a URL on cardex.zip; null for any other site. */
export function cardexOwnUrl(path) {
    const url = cardexAbsolute(path);
    return url && isCardexUrl(url) ? url : null;
}

export function cardexCardPageUrl(slug) {
    return `${CARDEX_SITE}/c/${encodeURIComponent(slug)}`;
}

// a slug is words and a hex suffix: letters, digits and hyphens
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,300}$/i;
export function cardexSlugOf(value) {
    const s = String(value ?? '').trim();
    return SLUG_RE.test(s) ? s : null;
}

// an origin path: <source>/<that site's id>, as cardex keeps one character across its versions
export function cardexOriginOf(value) {
    const s = String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
    const m = /^([a-z_]+)\/(.+)$/.exec(s);
    return m && SOURCE_VALUES.has(m[1]) ? s : null;
}

const ORIGINS_API_PREFIX = '/api/v1/origins/';

/**
 * An origin as cardex's /origins API takes it (<source>/<external id>). cardex's website path for a
 * Chub origin has a "characters" segment the API does not take (/chub/characters/<user>/<slug> is
 * chub/<user>/<slug> there), and earlier imports kept the website path; this maps it.
 */
export function cardexOriginId(value) {
    const s = cardexOriginOf(value);
    return s ? s.replace(/^chub\/characters\//, 'chub/') : null;
}

/** The origin id of one of a card's origins: its api_path less /api/v1/origins/, else source and external id. */
function originIdOf(o) {
    const api = typeof o?.api_path === 'string' && o.api_path.startsWith(ORIGINS_API_PREFIX)
        ? o.api_path.slice(ORIGINS_API_PREFIX.length) : null;
    const ext = o?.source && o?.external_id ? `${o.source}/${o.external_id}` : null;
    return cardexOriginId(api) || cardexOriginId(ext) || cardexOriginId(o?.path);
}

/**
 * A search result as the browse view reads it; null without a slug.
 * @returns {{id: string, slug: string, name: string, author: string, authorSource: string, authorHandle: string, tags: string[], tagline: string, nsfw: boolean, kind: string, tokens: number|null, popularity: number|null, thumb: string|null, image: string|null, updatedAt: string|null}|null}
 */
export function normalizeCardexItem(raw) {
    const slug = cardexSlugOf(raw?.slug);
    if (!slug) return null;
    return {
        id: slug,
        slug,
        name: String(raw.name ?? '').trim(),
        author: String(raw.creator?.name ?? '').trim(),
        authorHandle: raw.creator?.handle ?? '',
        authorSource: String(raw.creator?.source ?? ''),
        tags: Array.isArray(raw.tags) ? raw.tags.map(t => String(t ?? '').trim()).filter(Boolean) : [],
        tagline: typeof raw.tagline === 'string' ? raw.tagline : '',
        nsfw: raw.nsfw === true,
        kind: String(raw.kind ?? 'character'),
        tokens: Number.isFinite(raw.token_count) ? raw.token_count : null,
        popularity: Number.isFinite(raw.stats?.popularity) ? raw.stats.popularity : null,
        thumb: cardexOwnUrl(raw.thumbnail_url),
        image: cardexOwnUrl(raw.image_url),
        updatedAt: raw.updated_at || null,
    };
}

// cardex answers a download asked right after another request with 429 (Retry-After: 1); a few patient
// retries ride that out.
const RETRY_WAITS_MS = [1500, 3000, 6000];

function statusError(status, text) {
    const err = new Error(status === 429
        ? 'cardex is rate-limiting requests right now; wait a few seconds and try again'
        : `cardex answered HTTP ${status}${text ? `: ${String(text).slice(0, 160)}` : ''}`);
    err.status = status;
    return err;
}

const NETWORK_DOWN = 'No network connection: cardex.zip could not be reached. Check the phone\'s connection and try again';

function networkError(message) {
    const err = new Error(message);
    err.network = true;
    return err;
}

// One request, straight to cardex; if the browser blocks it (network or CORS), this one request goes
// through SillyTavern's CORS proxy instead. Nothing is remembered between requests. cardex's API
// answers any origin, so a request that fails outright is most often the network: offline, it is
// said so, and no proxy is tried.
async function fetchOnce(url, signal) {
    const opts = signal ? { signal } : {};
    let resp;
    try {
        resp = await fetch(url, opts);
    } catch (e) {
        if (e?.name === 'AbortError') throw e;
        if (globalThis.navigator?.onLine === false) throw networkError(NETWORK_DOWN);
        try {
            resp = await fetch(`/proxy/${proxyEncode(url)}`, opts);
        } catch (e2) {
            if (e2?.name === 'AbortError') throw e2;
            throw networkError('Could not reach cardex.zip: check the network connection (or SillyTavern is not running)');
        }
        if (resp.status === 404 || resp.status === 403) {
            throw networkError('Could not reach cardex.zip: check the network connection and try again. If the network works, '
                + 'something blocks cardex.zip in the browser; turning on SillyTavern\'s CORS proxy (enableCorsProxy in config.yaml) lets CL go through SillyTavern');
        }
        if (resp.status >= 500) {
            throw networkError('Could not reach cardex.zip, directly or through SillyTavern: check the network connection and try again');
        }
    }
    if (!resp.ok) throw statusError(resp.status, await resp.text().catch(() => ''));
    return resp;
}

async function cardexFetch(url, { signal = null } = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fetchOnce(url, signal);
        } catch (e) {
            if (e?.status !== 429 || attempt >= RETRY_WAITS_MS.length || signal?.aborted) throw e;
            await new Promise(r => setTimeout(r, RETRY_WAITS_MS[attempt]));
        }
    }
}

/**
 * One page of results, for a v2 state or a v1 search.
 * @returns {Promise<{rows: Object[], hasMore: boolean, unknownTags: string[]}>}
 */
export async function searchCardex(search, page = 1, { signal = null } = {}) {
    const state = normalizeCardexState(search).state;
    const qs = stateParams(state, page);
    // semantic search (which needs words) stops far earlier, and a later page would repeat the last
    const maxPage = state.mode === 'semantic' && state.q ? CARDEX_MAX_SEMANTIC_PAGE : CARDEX_MAX_PAGE;
    const resp = await cardexFetch(`${API}/search${qs ? `?${qs}` : ''}`, { signal });
    const body = await readJsonClassified(resp);
    const items = Array.isArray(body?.items) ? body.items : [];
    const a = body?.author;
    return {
        rows: items.map(normalizeCardexItem).filter(Boolean),
        hasMore: body?.has_more === true && page < maxPage,
        unknownTags: Array.isArray(body?.unknown_tags) ? body.unknown_tags.map(String) : [],
        // a search by one author names that author, even when none of their cards is on this page
        author: a?.source && a?.handle && a?.display_name ? { id: `${a.source}/${a.handle}`, name: String(a.display_name) } : null,
    };
}

/** The account handle in a creator's page path (/u/<source>/<handle>), or ''. */
function handleFromCreatorPath(creator) {
    const m = /^\/u\/([^/]+)\/([^/?#]+)$/.exec(String(creator?.path || ''));
    if (!m || (creator?.source && m[1] !== creator.source)) return '';
    try { return decodeURIComponent(m[2]); } catch { return m[2]; }
}

async function fetchJson(path, signal) {
    const resp = await cardexFetch(`${API}${path}`, { signal });
    return readJsonClassified(resp);
}

function lookupQuery(q, cursor) {
    const parts = [];
    if (q) parts.push(`q=${encodeURIComponent(q)}`);
    parts.push(`limit=${LOOKUP_LIMIT}`);
    if (cursor) parts.push(`cursor=${encodeURIComponent(cursor)}`);
    return parts.join('&');
}

/**
 * Tags matching `q`, or without it the most-used tags. Pass `next` back as `cursor` for more.
 * `matched` is the alias that matched, when the tag was found through one; `matchKind` is how cardex
 * matched it ('direct', 'alternative', or 'split' for one part of a compound word such as "elfgirl").
 * @returns {Promise<{tags: {slug: string, label: string, count: number, matched: string|null, matchKind: string|null}[], next: string|number|null}>}
 */
export async function fetchCardexTags({ q = '', cursor = null, signal = null } = {}) {
    const text = String(q ?? '').trim();
    // the most-used list takes no cursor, only a page number (200 a page)
    const path = text ? `/tags?${lookupQuery(text, cursor)}` : `/tags${cursor > 1 ? `?page=${cursor}` : ''}`;
    const body = await fetchJson(path, signal);
    const tags = (Array.isArray(body?.tags) ? body.tags : []).filter(t => t?.slug).map(t => ({
        slug: String(t.slug),
        label: String(t.label ?? t.slug),
        count: Number(t.card_count) || 0,
        matched: t.via_alias && t.matched_label ? String(t.matched_label) : null,
        matchKind: typeof t.match_kind === 'string' ? t.match_kind : null,
    }));
    let next = body?.next ?? null;
    if (!text) next = body?.page < body?.pages ? body.page + 1 : null;
    return { tags, next };
}

/**
 * Authors matching `q`, or without it those with the most cards. Pass `next` back as `cursor` for more.
 * @returns {Promise<{authors: {id: string, name: string, source: string, count: number}[], next: string|null}>}
 */
export async function fetchCardexAuthors({ q = '', cursor = null, signal = null } = {}) {
    const body = await fetchJson(`/search/authors?${lookupQuery(String(q ?? '').trim(), cursor)}`, signal);
    const authors = (Array.isArray(body?.authors) ? body.authors : []).filter(a => a?.source && a?.handle).map(a => ({
        id: `${a.source}/${a.handle}`,
        name: String(a.display_name || a.handle),
        source: String(a.source),
        count: Number(a.card_count) || 0,
    }));
    return { authors, next: body?.next ?? null };
}

/**
 * How many results a search has. `capped`: cardex stopped counting at its cap; `timedOut`: it ran
 * out of time, so the total is a lower bound; `pages`: how many pages of CARDEX_PAGE_SIZE it serves.
 * @returns {Promise<{total: number|null, capped: boolean, timedOut: boolean, pages: number|null}>}
 */
export async function fetchCardexCount(state, { signal = null } = {}) {
    const qs = stateParams(normalizeCardexState(state).state, 1); // page 1 writes no `page`
    const body = await fetchJson(`/search/count${qs ? `?${qs}` : ''}`, signal);
    return {
        total: Number.isFinite(body?.total) ? body.total : null,
        capped: body?.capped === true,
        timedOut: body?.timed_out === true,
        pages: Number.isFinite(body?.pages) ? body.pages : null,
    };
}

/**
 * A card's page data, read down to what the preview, the import and the update check use.
 * @param {string} slug
 */
export async function fetchCardexCard(slug, { signal = null } = {}) {
    const id = cardexSlugOf(slug);
    if (!id) throw new Error(`"${slug}" is not a cardex card`);
    const resp = await cardexFetch(`${API}/cards/${encodeURIComponent(id)}`, { signal });
    return normalizeCardexDetail(await readJsonClassified(resp));
}

/** The card an origin holds now (its latest version). Takes the website form of a Chub origin too. */
export async function fetchCardexOrigin(origin, { signal = null } = {}) {
    const path = cardexOriginId(origin);
    if (!path) throw new Error(`"${origin}" is not a cardex origin`);
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const resp = await cardexFetch(`${API}/origins/${encoded}`, { signal });
    return normalizeCardexDetail(await readJsonClassified(resp));
}

function normalizeCardexDetail(d) {
    const card = d?.card || {};
    const slug = cardexSlugOf(card.slug);
    if (!slug) return null;
    const files = Array.isArray(d.files) ? d.files : [];
    const file = files.find(f => f?.current) || files.find(f => f?.is_original) || files[0] || null;
    const origins = Array.isArray(d.origins) ? d.origins : [];
    const main = origins.find(o => o?.path === d.main_origin?.path) || origins[0] || null;
    const top = d.top || {};
    const def = d.definition || {};
    return {
        id: slug,
        slug,
        name: String(top.name?.value ?? def.name ?? '').trim(),
        author: String(d.creator?.name ?? top.creator?.value ?? '').trim(),
        authorSource: String(d.creator?.source ?? ''),
        authorHandle: d.creator?.handle ? String(d.creator.handle) : handleFromCreatorPath(d.creator),
        tags: Array.isArray(card.tags) ? card.tags.map(t => String(t?.label ?? t?.slug ?? '').trim()).filter(Boolean) : [],
        tagline: typeof top.tagline?.value === 'string' ? top.tagline.value : '',
        nsfw: card.nsfw === true,
        kind: String(card.kind ?? 'character'),
        tokens: Number.isFinite(card.token_budget) ? card.token_budget : null,
        popularity: Number.isFinite(main?.stats?.download_count) ? main.stats.download_count : null,
        image: cardexOwnUrl(top.cover?.image?.url),
        thumb: cardexOwnUrl(top.cover?.image?.thumb_url),
        firstSeen: card.first_seen_at || null,
        createdAt: d.estimated_creation?.at || null,
        description: typeof top.description?.value === 'string' ? top.description.value : (def.description || ''),
        creatorNotes: typeof def.creator_notes === 'string' ? def.creator_notes : '',
        firstMes: typeof def.first_mes === 'string' ? def.first_mes : '',
        origin: (main && originIdOf(main)) || cardexOriginId(d.main_origin?.path),
        origins: origins.map(o => ({
            label: String(o?.source_label || o?.source || ''),
            url: typeof o?.source_url === 'string' && /^https?:\/\//.test(o.source_url) ? o.source_url : null,
            removed: !!o?.removal,
        })).filter(o => o.label),
        versions: (Array.isArray(main?.versions) ? main.versions : []).map(v => ({
            slug: cardexSlugOf(v?.slug),
            from: v?.active_from || null,
            current: v?.is_current === true,
        })).filter(v => v.slug),
        jsonUrl: cardexOwnUrl(file?.downloads?.json),
        pngUrl: cardexOwnUrl(file?.downloads?.mirrored || file?.downloads?.self_contained),
        fileKind: String(file?.kind ?? ''),
        assetCount: Number(d.assets?.total) || 0,
    };
}

/** The card itself, as cardex writes it out (V2 or V3 JSON, { spec, data }). */
export async function downloadCardexJson(detail, { signal = null } = {}) {
    if (!detail?.jsonUrl) throw new Error('cardex offers no JSON download for this card');
    if (!isCardexUrl(detail.jsonUrl)) throw new Error('The card\'s download is not on cardex.zip, so it was not fetched');
    const resp = await cardexFetch(detail.jsonUrl, { signal });
    const card = await readJsonClassified(resp);
    if (!card || typeof card !== 'object' || !card.data || typeof card.data !== 'object') {
        throw new Error(card?.message || 'cardex answered something other than a card');
    }
    return card;
}

/**
 * The cover picture's bytes, or null. First the "mirrored" download (cardex's card PNG, which the
 * API serves to any origin), then the picture files through SillyTavern's CORS proxy (the browser
 * cannot read them directly).
 */
export async function downloadCardexPicture(detail, { signal = null } = {}) {
    // only cardex.zip's own files are fetched, or handed to SillyTavern's proxy
    if (detail?.pngUrl && isCardexUrl(detail.pngUrl)) {
        try {
            const resp = await cardexFetch(detail.pngUrl, { signal });
            return await resp.arrayBuffer();
        } catch (e) {
            if (signal?.aborted) throw e;
        }
    }
    for (const url of [detail?.image, detail?.thumb].filter(isCardexUrl)) {
        try {
            const resp = await fetch(`/proxy/${proxyEncode(url)}`, signal ? { signal } : {});
            if (resp.ok) return await resp.arrayBuffer();
        } catch (e) {
            if (signal?.aborted) throw e;
        }
    }
    return null;
}
