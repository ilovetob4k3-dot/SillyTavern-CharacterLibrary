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
const SORT_VALUES = new Set(CARDEX_SORTS.map(s => s.value));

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

// cardex refuses pages past 417 (24 a page, so about ten thousand results)
export const CARDEX_PAGE_SIZE = 24;
const CARDEX_MAX_PAGE = 417;
const CARDEX_MAX_SEMANTIC_PAGE = 10;
const LOOKUP_LIMIT = 50;

/** A search with nothing set: what a fresh view and "Clear filters" start from. */
export function emptyCardexSearch() {
    return {
        q: '',
        sort: 'newest',
        tags: [],
        anyTags: [],     // groups: [['knight','soldier'], ['elf','fairy']] = (knight OR soldier) AND (elf OR fairy)
        notTags: [],
        source: [],
        notSource: [],
        nsfw: 'include',
        kind: 'both',
        minTokens: null,
        maxTokens: null,
        excludeForks: false,
        author: '',
    };
}

// a tag as cardex keys it: lowercase, spaces as hyphens
export function cardexTagSlug(text) {
    return String(text ?? '').trim().toLowerCase().replace(/\s+/g, '-');
}

/** "female, oc" -> ['female', 'oc'] */
export function parseTagList(text) {
    return [...new Set(String(text ?? '').split(',').map(cardexTagSlug).filter(Boolean))];
}

/** "knight|soldier, elf|fairy" -> [['knight','soldier'], ['elf','fairy']] */
export function parseTagGroups(text) {
    return String(text ?? '').split(',')
        .map(group => [...new Set(group.split('|').map(cardexTagSlug).filter(Boolean))])
        .filter(group => group.length > 0);
}

export function tagListText(tags) { return (tags || []).join(', '); }
export function tagGroupsText(groups) { return (groups || []).map(g => g.join('|')).join(', '); }

function finiteToken(v) {
    const n = Number(v);
    return v === '' || v == null || !Number.isFinite(n) || n < 0 ? null : Math.floor(n);
}

/** A stored or typed search made safe: unknown keys dropped, every field its expected shape. */
export function normalizeCardexSearch(raw) {
    const s = { ...emptyCardexSearch(), ...(raw && typeof raw === 'object' ? raw : {}) };
    const list = (v) => Array.isArray(v) ? [...new Set(v.map(cardexTagSlug).filter(Boolean))] : [];
    return {
        q: String(s.q ?? '').slice(0, 500),
        sort: SORT_VALUES.has(s.sort) ? s.sort : 'newest',
        tags: list(s.tags),
        anyTags: Array.isArray(s.anyTags) ? s.anyTags.map(list).filter(g => g.length) : [],
        notTags: list(s.notTags),
        source: Array.isArray(s.source) ? s.source.filter(v => SOURCE_VALUES.has(v)) : [],
        notSource: Array.isArray(s.notSource) ? s.notSource.filter(v => SOURCE_VALUES.has(v)) : [],
        nsfw: CARDEX_NSFW.some(n => n.value === s.nsfw) ? s.nsfw : 'include',
        kind: CARDEX_KINDS.some(k => k.value === s.kind) ? s.kind : 'both',
        minTokens: finiteToken(s.minTokens),
        maxTokens: finiteToken(s.maxTokens),
        excludeForks: s.excludeForks === true,
        author: String(s.author ?? '').trim().slice(0, 200),
    };
}

/** How many filters (beyond the text and the sort) a search sets: the Filters button's badge. */
export function countCardexFilters(search) {
    const s = normalizeCardexSearch(search);
    return [
        s.tags.length, s.anyTags.length, s.notTags.length, s.source.length, s.notSource.length,
        s.nsfw !== 'include', s.kind !== 'both', s.minTokens != null, s.maxTokens != null, s.excludeForks, !!s.author,
    ].filter(Boolean).length;
}

// cardex's own query-string writer: keys sorted, lists joined by ",", any-of groups by "|"
export function encodeValue(v) {
    return encodeURIComponent(v).replace(/%2C/gi, ',').replace(/%7C/gi, '|');
}

// The v1 builder: requests are now built by cardex-filters.js; this goes with the v1 view.
function cardexParams(search, page) {
    const s = normalizeCardexSearch(search);
    const p = {};
    if (s.q) p.q = s.q;
    if (s.author) p.author = s.author;
    if (s.tags.length) p.tags = [...s.tags].sort().slice(0, 20).join(',');
    if (s.anyTags.length) p.any_tags = s.anyTags.map(g => g.join('|')).join(',');
    if (s.notTags.length) p.not_tags = s.notTags.join(',');
    if (s.source.length && s.source.length < SOURCE_VALUES.size) p.source = s.source.join(',');
    if (s.notSource.length) p.not_source = s.notSource.join(',');
    if (s.nsfw !== 'include') p.nsfw = s.nsfw;
    if (s.kind !== 'both') p.kind = s.kind;
    let [min, max] = [s.minTokens, s.maxTokens];
    if (min != null && max != null && min > max) [min, max] = [max, min];
    if (min != null) p.min_tokens = String(min);
    if (max != null) p.max_tokens = String(max);
    if (s.excludeForks) p.exclude_forks = 'true';
    // relevance only means something with words to rank by
    p.sort = s.sort === 'relevance' && !s.q ? 'newest' : s.sort;
    if (page > 1) p.page = String(Math.min(page, CARDEX_MAX_PAGE));
    return Object.keys(p).sort().map(k => `${encodeURIComponent(k)}=${encodeValue(p[k])}`).join('&');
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
        thumb: cardexAbsolute(raw.thumbnail_url),
        image: cardexAbsolute(raw.image_url),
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

// One request, straight to cardex; if the browser blocks it (network or CORS), this one request goes
// through SillyTavern's CORS proxy instead. Nothing is remembered between requests.
async function fetchOnce(url, signal) {
    const opts = signal ? { signal } : {};
    let resp;
    try {
        resp = await fetch(url, opts);
    } catch (e) {
        if (e?.name === 'AbortError') throw e;
        try {
            resp = await fetch(`/proxy/${proxyEncode(url)}`, opts);
        } catch (e2) {
            if (e2?.name === 'AbortError') throw e2;
            throw new Error('Could not reach cardex.zip (network problem, or SillyTavern is not running)');
        }
        if (resp.status === 404 || resp.status === 403) {
            throw new Error('The browser could not reach cardex.zip directly, and SillyTavern\'s CORS proxy is off (enableCorsProxy in config.yaml)');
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
    return {
        rows: items.map(normalizeCardexItem).filter(Boolean),
        hasMore: body?.has_more === true && page < maxPage,
        unknownTags: Array.isArray(body?.unknown_tags) ? body.unknown_tags.map(String) : [],
    };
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
 * `matched` is the alias that matched, when the tag was found through one.
 * @returns {Promise<{tags: {slug: string, label: string, count: number, matched: string|null}[], next: string|number|null}>}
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
 * How many results a search has; `capped` means cardex stopped counting there.
 * @returns {Promise<{total: number|null, capped: boolean}>}
 */
export async function fetchCardexCount(state, { signal = null } = {}) {
    const qs = stateParams(normalizeCardexState(state).state, 1); // page 1 writes no `page`
    const body = await fetchJson(`/search/count${qs ? `?${qs}` : ''}`, signal);
    return { total: Number.isFinite(body?.total) ? body.total : null, capped: body?.capped === true };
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

/** The card an origin holds now (its latest version). */
export async function fetchCardexOrigin(origin, { signal = null } = {}) {
    const path = cardexOriginOf(origin);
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
        tags: Array.isArray(card.tags) ? card.tags.map(t => String(t?.label ?? t?.slug ?? '').trim()).filter(Boolean) : [],
        tagline: typeof top.tagline?.value === 'string' ? top.tagline.value : '',
        nsfw: card.nsfw === true,
        kind: String(card.kind ?? 'character'),
        tokens: Number.isFinite(card.token_budget) ? card.token_budget : null,
        popularity: Number.isFinite(main?.stats?.download_count) ? main.stats.download_count : null,
        image: cardexAbsolute(top.cover?.image?.url),
        thumb: cardexAbsolute(top.cover?.image?.thumb_url),
        firstSeen: card.first_seen_at || null,
        createdAt: d.estimated_creation?.at || null,
        description: typeof top.description?.value === 'string' ? top.description.value : (def.description || ''),
        creatorNotes: typeof def.creator_notes === 'string' ? def.creator_notes : '',
        firstMes: typeof def.first_mes === 'string' ? def.first_mes : '',
        origin: cardexOriginOf(d.main_origin?.path ?? main?.path),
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
        jsonUrl: cardexAbsolute(file?.downloads?.json),
        pngUrl: cardexAbsolute(file?.downloads?.mirrored || file?.downloads?.self_contained),
        fileKind: String(file?.kind ?? ''),
        assetCount: Number(d.assets?.total) || 0,
    };
}

/** The card itself, as cardex writes it out (V2 or V3 JSON, { spec, data }). */
export async function downloadCardexJson(detail, { signal = null } = {}) {
    if (!detail?.jsonUrl) throw new Error('cardex offers no JSON download for this card');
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
    if (detail?.pngUrl) {
        try {
            const resp = await cardexFetch(detail.pngUrl, { signal });
            return await resp.arrayBuffer();
        } catch (e) {
            if (signal?.aborted) throw e;
        }
    }
    for (const url of [detail?.image, detail?.thumb].filter(Boolean)) {
        try {
            const resp = await fetch(`/proxy/${proxyEncode(url)}`, signal ? { signal } : {});
            if (resp.ok) return await resp.arrayBuffer();
        } catch (e) {
            if (signal?.aborted) throw e;
        }
    }
    return null;
}
