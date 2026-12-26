// Shared CharacterTavern API utilities - used by both chartavern-provider.js and chartavern-browse.js
//
// Contains constants, fetch helpers, and text utilities for character-tavern.com.
//
// The site has no public JSON API any more (its /api/search/cards, /api/character and
// /api/catalog/top-tags answer 404 since December 2026). Its pages read their data from
// <page>/__data.json, which is what this file asks too; sveltekit-data.js unpacks it.

// ========================================
// CONSTANTS
// ========================================

import { CL_HELPER_PLUGIN_BASE as CL_HELPER_CT_BASE } from '../provider-utils.js';
export { CL_HELPER_CT_BASE };

export const CT_API_BASE = 'https://character-tavern.com/api';
export const CT_SITE_BASE = 'https://character-tavern.com';
export const CT_CARDS_CDN = 'https://ct-cards.storage.character-tavern.com';

// The site's own lists, under its own names.
export const CT_SORT_OPTIONS = {
    best: 'Best',
    new_noteworthy: 'New & Noteworthy',
    popular: 'Popular',
    most_liked: 'Top Rated',
    hidden_gems: 'Hidden Gems',
    newest: 'Newest',
    recently_updated: 'Recently Updated',
};
// Saved settings and older code may still hold the names from before the redesign.
const CT_OLD_SORTS = { most_popular: 'popular', trending: 'new_noteworthy', most_likes: 'most_liked' };

/** A sort name the site knows: the old names are translated, anything else is "best", as on the site. */
export function ctSort(sort) {
    const s = CT_OLD_SORTS[sort] || sort;
    return Object.hasOwn(CT_SORT_OPTIONS, s) ? s : 'best';
}

// ========================================
// NETWORK (shared)
// ========================================

import { fetchWithProxy, readJsonClassified } from '../provider-utils.js';
import { parseSveltekitData } from '../sveltekit-data.js';
export { fetchWithProxy };

// ========================================
// AUTH - cl-helper cookie session
// ========================================

let ctSessionActive = false;

/**
 * Check if the cl-helper plugin is reachable.
 * @param {Function} apiRequest - CoreAPI.apiRequest
 * @returns {Promise<boolean>}
 */
export async function checkCtPluginAvailable(apiRequest) {
    try {
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/health`);
        if (!resp.ok) return false;
        const data = await resp.json();
        return data?.ok === true;
    } catch {
        return false;
    }
}

/**
 * Check if a CT session is active in cl-helper.
 * @param {Function} apiRequest - CoreAPI.apiRequest
 * @returns {Promise<boolean>}
 */
export async function checkCtSession(apiRequest) {
    try {
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/ct-session`);
        if (!resp.ok) return false;
        const data = await resp.json();
        ctSessionActive = data?.active === true;
        return ctSessionActive;
    } catch {
        ctSessionActive = false;
        return false;
    }
}

/**
 * Store cookies in cl-helper for proxied CT requests.
 * @param {Function} apiRequest
 * @param {string} cookieString - Raw cookie header value (e.g. "session=abc123")
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function ctSetCookie(apiRequest, cookieString) {
    try {
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/ct-set-cookie`, 'POST', {
            cookie: cookieString,
        });
        if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            return { ok: false, error: `Server returned ${resp.status}: ${text.substring(0, 100)}` };
        }
        const data = await resp.json();
        if (data?.ok) {
            ctSessionActive = true;
            return { ok: true };
        }
        return { ok: false, error: data?.error || 'Failed to store cookies' };
    } catch (err) {
        return { ok: false, error: err.message || 'Network error' };
    }
}

/**
 * Validate stored CT cookies by making a test request through cl-helper.
 * Clears session state if cookies are expired/invalid.
 * @param {Function} apiRequest
 * @returns {Promise<{valid: boolean, reason?: string}>}
 */
export async function ctValidateSession(apiRequest) {
    try {
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/ct-validate`);
        // Client-side failures never judged the cookie, so they are transient by construction
        if (!resp.ok) return { valid: false, transient: true, reason: 'validation request failed' };
        const data = await resp.json();
        if (!data?.valid) {
            ctSessionActive = false;
        }
        return data;
    } catch {
        ctSessionActive = false;
        return { valid: false, transient: true, reason: 'network error' };
    }
}

/**
 * Log out from CharacterTavern via cl-helper.
 * @param {Function} apiRequest
 */
export async function ctLogout(apiRequest) {
    try {
        await apiRequest(`${CL_HELPER_CT_BASE}/ct-logout`, 'POST');
    } catch { /* ignore */ }
    ctSessionActive = false;
}

/** @returns {boolean} */
export function isCtSessionActive() {
    return ctSessionActive;
}

/**
 * Richer session read: the last-known rolling expiry cl-helper snapshotted from CT's
 * Set-Cookie. Purely a stored-state read (no CT request), so it never slides the window.
 * @param {Function} apiRequest
 * @returns {Promise<{active: boolean, expires: number|null}>} expires in ms epoch
 */
export async function fetchCtSessionInfo(apiRequest) {
    try {
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/ct-session`);
        if (!resp.ok) return { active: false, expires: null };
        const data = await resp.json();
        ctSessionActive = data?.active === true;
        return { active: ctSessionActive, expires: data?.expires ?? null };
    } catch {
        return { active: false, expires: null };
    }
}

// One /health probe per session backing ctFetch's transport choice; concurrent callers share it.
let _ctHelperProbe = null;

function ctHelperAvailable(apiRequest) {
    if (!apiRequest) return Promise.resolve(false);
    if (!_ctHelperProbe) _ctHelperProbe = checkCtPluginAvailable(apiRequest);
    return _ctHelperProbe;
}

let _ctHelperTooOld = false;

/**
 * Whether cl-helper turned down the site's new addresses (before 1.16.0 it only knew the old ones).
 * Browsing still works without it, but not with the CharacterTavern sign-in, which only cl-helper has.
 */
export const ctHelperTooOld = () => _ctHelperTooOld;

/**
 * Fetch a CT URL, routing through cl-helper's /ct-proxy whenever cl-helper is available.
 * @param {string} url - Full CT URL (e.g. https://character-tavern.com/search/cards/__data.json?...)
 * @param {Function} [apiRequest] - CoreAPI.apiRequest (required for proxied requests)
 * @returns {Promise<Response>}
 */
async function ctFetch(url, apiRequest) {
    // /ct-proxy is preferred even with NO session, not just for the cookie: ST's /proxy/ forwards
    // the browser's Accept-Encoding (modern Chrome/Firefox advertise zstd), CT's edge then answers
    // zstd, and STs node-fetch pipe can neither decompress it nor forward the Content-Encoding
    // header, so the browser receives undecodable bytes. /ct-proxy negotiates only encodings its
    // runtime can decode, so its responses always arrive readable.
    if (apiRequest && (ctSessionActive || await ctHelperAvailable(apiRequest))) {
        const path = url.replace(CT_SITE_BASE, '');
        const resp = await apiRequest(`${CL_HELPER_CT_BASE}/ct-proxy${path}`);
        if (resp.status !== 403) return resp;
        const text = await resp.text().catch(() => '');
        if (!text.includes('Proxy path not allowed')) return new Response(text, { status: 403 });
        _ctHelperTooOld = true;
    }
    return fetchWithProxy(url);
}

/** A page's data. A node the site refused is an Error with its status; `pick` says which node counts. */
async function ctPageData(path, params, pick, apiRequest) {
    const q = params?.toString();
    const resp = await ctFetch(`${CT_SITE_BASE}${path}/__data.json${q ? `?${q}` : ''}`, apiRequest);
    if (!resp.ok) await readJsonClassified(resp); // throws, with the reason
    const page = parseSveltekitData(await resp.text());
    if (!page) throw new Error('CharacterTavern answered with something other than its page data. The site may have changed again.');
    const node = page.nodes[pick < 0 ? page.nodes.length + pick : pick];
    if (node?.error) {
        const err = new Error(`CharacterTavern: ${node.error.message || 'refused'} (HTTP ${node.error.status || '?'})`);
        err.status = node.error.status;
        throw err;
    }
    return { data: node?.data || {}, late: page.late };
}

/** The site only marks a listed card as mature by giving it content warnings. */
const hitFrom = (h, author) => ({
    ...h,
    author: h.author || author || h.path?.split('/')[0] || '',
    totalTokens: h.permanentTokens ?? h.tokenTotal ?? h.totalTokens ?? 0,
    contentWarnings: h.contentWarnings || h.warnings || [],
    isNSFW: h.isNSFW ?? (h.contentWarnings || h.warnings || []).length > 0,
});

/** The site's lorebook as a V2 character_book, or null. */
function bookFrom(book) {
    const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(k => String(k).trim()).filter(Boolean);
    const entries = (book?.entries || []).filter(Boolean);
    if (!entries.length) return null;
    return {
        name: book.name || '',
        description: book.description || '',
        ...(Number.isFinite(book.scanDepth) && { scan_depth: book.scanDepth }),
        extensions: {},
        entries: entries.map((e, i) => ({
            id: e.id ?? i,
            keys: list(e.keys),
            secondary_keys: list(e.secondaryKeys),
            comment: e.name || '',
            name: e.name || '',
            content: e.content || '',
            constant: !!e.constant,
            selective: list(e.secondaryKeys).length > 0,
            enabled: e.enabled !== false,
            insertion_order: e.insertionOrder ?? 100,
            extensions: {},
        })),
    };
}

// ========================================
// API FUNCTIONS
// ========================================

/**
 * Search the catalogue, 30 cards a page.
 * @param {Object} opts
 * @param {Function} [apiRequest] - CoreAPI.apiRequest for authenticated proxy
 * @returns {Promise<{hits: Array, totalHits: number, totalPages: number, page: number, hiddenByPrefs?: boolean}>}
 */
export async function searchCards(opts = {}, apiRequest) {
    const {
        query = '',
        sort = 'best',
        page = 1,
        tags = '',
        excludeTags = '',
        minimumTokens,
        maximumTokens,
        hasLorebook,
        isOC,
        nsfw = true
    } = opts;

    const params = new URLSearchParams();
    params.set('x-sveltekit-invalidated', '001'); // the results only, not the whole tag catalogue
    if (query) params.set('query', query);
    params.set('sort', ctSort(sort));
    params.set('page', String(page));
    if (tags) params.set('tags', tags);
    // There is no SFW switch on the site: leaving out the nsfw tag is the nearest thing
    const exclude = excludeTags.split(',').map(t => t.trim()).filter(Boolean);
    if (!nsfw && !exclude.includes('nsfw')) exclude.push('nsfw');
    if (exclude.length) params.set('exclude_tags', exclude.join(','));
    if (minimumTokens != null) params.set('minimum_tokens', String(minimumTokens));
    if (maximumTokens != null) params.set('maximum_tokens', String(maximumTokens));
    if (hasLorebook) params.set('hasLorebook', 'true');
    if (isOC) params.set('isOC', 'true');

    let data;
    try {
        ({ data } = await ctPageData('/search/cards', params, -1, apiRequest));
    } catch (err) {
        // the site answers 404 for a page past the last one
        if (err.status === 404 && page > 1) return { hits: [], totalHits: 0, totalPages: page - 1, page };
        throw err;
    }
    const r = data.searchResults || {};
    return { ...r, hits: (r.hits || []).filter(Boolean).map(h => hitFrom(h)), totalHits: r.totalHits || 0, totalPages: r.totalPages || 0, page: r.page || page };
}

/**
 * A card's full details, with its tags, likes, other greetings and lorebook.
 * @param {string} author
 * @param {string} slug
 * @param {Function} [apiRequest] - CoreAPI.apiRequest for authenticated proxy
 * @returns {Promise<Object>} { card: {...}, ownerCTId: ... }
 */
export async function fetchCharacterDetail(author, slug, apiRequest) {
    const { data, late } = await ctPageData(`/character/${encodeURIComponent(author)}/${encodeURIComponent(slug)}`, null, -1, apiRequest);
    if (!data.character) throw new Error('CharacterTavern sent no card');
    const greetings = late(data.alternativeGreetings);
    return {
        card: {
            ...data.character,
            tags: data.tags || data.character.tags || [],
            contentWarnings: data.contentWarnings || [],
            likes: data.likesData?.likeCount ?? null,
            alternateGreetings: Array.isArray(greetings) ? greetings.filter(g => typeof g === 'string' && g.trim()) : [],
            characterBook: bookFrom(late(data.lorebook)),
        },
        ownerCTId: data.authorUserId || null,
    };
}

/**
 * One page of a creator's cards, from the creator's own page.
 * @returns {Promise<{hits: Array, totalPages: number, totalHits: number}>}
 */
export async function fetchAuthorCards(name, { page = 1, sort = 'newest' } = {}, apiRequest) {
    const params = new URLSearchParams({ page: String(page), sort });
    const { data } = await ctPageData(`/author/${encodeURIComponent(name)}`, params, -1, apiRequest);
    return { hits: (data.cards || []).map(h => hitFrom(h, name)), totalPages: data.pages || 1, totalHits: data.matches ?? 0 };
}

/** Creators whose name starts with or contains `text`. @returns {Promise<Array<{username: string, displayName: string}>>} */
export async function searchCreators(text, apiRequest) {
    const params = new URLSearchParams({ query: text, mode: 'creator' });
    const data = await readJsonClassified(await ctFetch(`${CT_API_BASE}/search/suggestions?${params}`, apiRequest));
    return (data.creators || []).map(c => ({ username: c.username, displayName: c.displayName || c.username }));
}

/**
 * Every tag in the catalogue, most used first.
 * @param {Function} [apiRequest] - CoreAPI.apiRequest for the cl-helper transport
 * @returns {Promise<Array<{tag: string, count: number}>>}
 */
export async function fetchTopTags(apiRequest) {
    const params = new URLSearchParams({ 'x-sveltekit-invalidated': '010' }); // the tag catalogue only
    const { data, late } = await ctPageData('/search/cards', params, 1, apiRequest);
    const tags = late(data.tagCatalogue)?.tags;
    if (!Array.isArray(tags)) throw new Error('CharacterTavern sent no tag list');
    return tags.map(t => ({ tag: t.value, count: t.count }));
}

// ========================================
// URL / PATH HELPERS
// ========================================

/**
 * Card image URL, full size.
 * @param {string} path - "author/slug" format
 * @returns {string}
 */
export function getAvatarUrl(path) {
    return `${CT_CARDS_CDN}/${path}.png`;
}

/** The small picture the site's own catalogue shows, for the grid. @param {string} path - "author/slug" */
export function getThumbUrl(path) {
    return `${getAvatarUrl(path)}?width=400&quality=80&format=auto`;
}

/**
 * Build full-size card PNG URL (for download / import).
 * @param {string} path - "author/slug" format
 * @returns {string}
 */
export function getCardPngUrl(path) {
    return `${CT_CARDS_CDN}/${path}.png`;
}

/**
 * Build the web page URL for a character.
 * @param {string} path - "author/slug" format
 * @returns {string}
 */
export function getCharacterPageUrl(path) {
    return `${CT_SITE_BASE}/character/${path}`;
}

/**
 * Parse a character-tavern.com URL into author/slug path.
 * Accepts: https://character-tavern.com/character/author/slug
 * @param {string} url
 * @returns {string|null} "author/slug" or null
 */
export function parseCharacterUrl(url) {
    if (!url) return null;
    try {
        const u = new URL(url.startsWith('http') ? url : `https://${url}`);
        if (!/^(www\.)?character-tavern\.com$/i.test(u.hostname)) return null;
        const match = u.pathname.match(/^\/character\/([^/]+)\/([^/]+)/);
        if (match) return `${match[1]}/${match[2]}`;
    } catch { /* ignore */ }
    return null;
}

// ========================================
// TEXT UTILITIES (shared + local)
// ========================================

export { slugify, stripHtml, formatNumber } from '../provider-utils.js';

/**
 * The clean character name. CT's `name` is the listing title ("Shy Cousin") while `inChatName`
 * carries the plain name ("Elara"), the same split Wyvern and JanitorAI have. Nullable, and real
 * data carries trailing spaces, so trim. Both search hits and the detail card have both fields.
 * @param {Object} apiData - CT card object (detail card or search hit)
 * @returns {string}
 */
export function getCtCharName(apiData) {
    return (apiData?.inChatName || '').trim() || apiData?.name || 'Unknown';
}

/**
 * Normalize tags into an array of strings.
 * CT API returns tags as an array; handles legacy space-separated strings too.
 */
export function parseTags(tags) {
    if (!tags) return [];
    if (Array.isArray(tags)) return tags.filter(Boolean);
    if (typeof tags === 'string') return tags.split(/\s+/).filter(Boolean);
    return [];
}
