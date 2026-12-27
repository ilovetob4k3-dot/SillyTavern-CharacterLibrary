// Wyvern's search as one state: what the filter sheet edits, what a saved search keeps, and the
// request it becomes. The site's own panel: sort, order, tags (all must match), token count, rating,
// has NPCs, verified creator. Its API also takes tags to leave out and one card per creator, which the
// site shows nowhere. Ratings past SFW need a logged-in account with Show NSFW on; the state keeps the
// wish and the browse view knows whether it can be honoured. Lorebook and alternate greetings are
// checked by CL on the cards that load. Pure.

import { tagPlace } from '../filter-sheet/tag-groups.js';
import { num, reduceCommon, chipList } from '../filter-sheet/sheet-kit.js';

export const WY_TAG_KEYS = Object.freeze({ inc: 'tags', exc: 'notTags' });
const MAX_TAGS = 20;

// Popular is Wyvern's trending list, about 30 cards in all (28 SFW in December 2026), so it is
// not the default: Top chatted ranks the whole catalogue.
export const WY_SORTS = [
    { value: 'messages', label: 'Top chatted' },
    { value: 'votes', label: 'Top liked' },
    { value: 'created_at', label: 'Recent' },
    { value: 'popular', label: 'Popular now (about 30 cards)' },
    { value: 'nsfw-popular', label: 'Popular NSFW' },
    { value: 'recommended', label: 'Recommended for you' },
    { value: 'relevance', label: 'Best match' },
];
/** Sorts that take an order; Best match and Recommended rank by themselves. */
const ORDERED = new Set(['popular', 'created_at', 'votes', 'messages', 'nsfw-popular']);

export const WY_CONTENT = [
    { value: 'sfw', label: 'SFW only' },
    { value: 'all', label: 'All' },
    { value: 'mature', label: 'Mature' },
    { value: 'explicit', label: 'Explicit' },
];

/** The order choice, worded for the sort it orders. */
export function wyOrders(sort) {
    return sort === 'created_at'
        ? [{ value: 'desc', label: 'Newest first' }, { value: 'asc', label: 'Oldest first' }]
        : [{ value: 'desc', label: 'Most first' }, { value: 'asc', label: 'Fewest first' }];
}
export const wyOrdered = (sort) => ORDERED.has(sort);

export const WY_DEFAULT_STATE = Object.freeze({
    view: 'browse',
    q: '',
    sort: 'messages',
    order: 'desc',
    tags: [],
    notTags: [],
    minTokens: null,
    maxTokens: null,
    hasNpcs: false,
    verifiedCreator: false,
    onePerCreator: false,
    content: 'sfw',
    hasLorebook: false,
    hasAltGreetings: false,
    hideOwned: false,
    hidePossible: false,
});

const text = (v) => (typeof v === 'string' ? v : '');
const lower = (v) => String(v).toLowerCase();

/** Tags as written, trimmed, each once whatever its case, at most MAX_TAGS. */
function tagList(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const t = String(raw ?? '').trim();
        if (t && !out.some(o => lower(o) === lower(t))) out.push(t);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}

/** @returns {{ state: object, dropped: string[] }} */
export function normalizeWyState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const dropped = [];
    const pick = (key, allowed) => {
        if (!(key in r)) return WY_DEFAULT_STATE[key];
        if (allowed.includes(r[key])) return r[key];
        dropped.push(key);
        return WY_DEFAULT_STATE[key];
    };
    const q = text(r.q);
    let sort = pick('sort', WY_SORTS.map(s => s.value));
    // Best match ranks words; with none it is the default list
    if (sort === 'relevance' && !q.trim()) sort = WY_DEFAULT_STATE.sort;
    const state = {
        view: pick('view', ['browse', 'following']),
        q,
        sort,
        order: pick('order', ['desc', 'asc']),
        tags: tagList(r.tags),
        notTags: tagList(r.notTags),
        minTokens: num(r.minTokens),
        maxTokens: num(r.maxTokens),
        hasNpcs: r.hasNpcs === true,
        verifiedCreator: r.verifiedCreator === true,
        onePerCreator: r.onePerCreator === true,
        content: pick('content', WY_CONTENT.map(c => c.value)),
        hasLorebook: r.hasLorebook === true,
        hasAltGreetings: r.hasAltGreetings === true,
        hideOwned: r.hideOwned === true,
        hidePossible: r.hidePossible === true,
    };
    return { state, dropped };
}

/**
 * The query for GET /exploreSearch/characters, and how to send it.
 * @param {{ signedIn?: boolean, alsoExclude?: string[], page?: number, limit?: number }} ctx
 *   signedIn: a Wyvern token is held; alsoExclude: the tags hidden everywhere in Settings
 * @returns {{ params: Record<string, string>, authed: boolean, recommended: boolean }}
 *   authed: send the token (the account's NSFW setting then applies); recommended: the
 *   account's own feed (/recommendations/characters), which takes none of the rest
 */
export function wyParams(state, { signedIn = false, alsoExclude = [], page = 1, limit = 48 } = {}) {
    const s = normalizeWyState(state).state;
    const p = { limit: String(limit), page: String(page) };
    const q = s.q.trim();
    if (q) p.q = q;
    if (wyOrdered(s.sort)) {
        p.sort = s.sort;
        p.order = s.order === 'asc' ? 'ASC' : 'DESC';
    }
    if (s.tags.length) p.tags = s.tags.join(',');
    const exclude = tagList([...s.notTags, ...alsoExclude]);
    if (exclude.length) p.excludeTags = exclude.join(',');
    if (s.minTokens != null) p.minTokens = String(s.minTokens);
    if (s.maxTokens != null) p.maxTokens = String(s.maxTokens);
    if (s.hasNpcs) p.hasNpcs = 'true';
    if (s.verifiedCreator) p.verifiedCreator = 'true';
    if (s.onePerCreator) p.onePerCreator = 'true';
    const authed = signedIn && s.content !== 'sfw';
    if (authed && (s.content === 'mature' || s.content === 'explicit')) p.rating = s.content;
    // signed in with all ratings: none sent. Popular NSFW answers without an account.
    else if (!authed && s.sort !== 'nsfw-popular') p.rating = 'none';
    return { params: p, authed, recommended: s.sort === 'recommended' };
}

const count = (n) => Number(n).toLocaleString('en-US');
const CONTENT_CHIP = { all: 'all', mature: 'mature', explicit: 'explicit' };

/** @param {{ signedIn?: boolean }} ctx whether ratings past SFW can be shown now */
export function wyChips(state, { signedIn = false } = {}) {
    const s = normalizeWyState(state).state;
    const { chips, add, off } = chipList(s);
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    const browse = s.view !== 'following';
    if (browse) {
        if (s.q.trim()) add('q', `“${s.q.trim()}”`, { q: '' });
        for (const t of s.tags) add(`tag:${t}`, `+ ${t}`, without('tags', t), 'include');
        for (const t of s.notTags) add(`notTag:${t}`, `− ${t}`, without('notTags', t), 'exclude');
        const parts = [s.minTokens != null && `≥ ${count(s.minTokens)}`, s.maxTokens != null && `≤ ${count(s.maxTokens)}`].filter(Boolean);
        if (parts.length) add('tokens', `${parts.join(' and ')} tokens`, { minTokens: null, maxTokens: null });
        off('hasNpcs', 'Has NPCs');
        off('verifiedCreator', 'Verified creators');
        off('onePerCreator', 'One per creator');
    }
    off('hasLorebook', 'Has a lorebook');
    off('hasAltGreetings', 'Has alternate greetings');
    if (browse) {
        if (s.content === 'sfw') add('content', 'SFW only (default)', { content: 'all' }, 'default');
        else add('content', `Rating: ${CONTENT_CHIP[s.content]}${signedIn ? '' : ' — log in to see it'}`, { content: 'sfw' });
        if (s.sort !== WY_DEFAULT_STATE.sort) add('sort', WY_SORTS.find(o => o.value === s.sort)?.label || s.sort, { sort: WY_DEFAULT_STATE.sort });
        if (wyOrdered(s.sort) && s.order === 'asc') add('order', wyOrders(s.sort)[1].label, { order: 'desc' });
    }
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** The catalogue ({ tag, count }) as chip rows, most used first; typed text narrows it. */
export function wyTagRows(state, catalogue, typed = '') {
    const want = lower(String(typed ?? '').trim().replace(/^-/, '').trim());
    const has = (t) => !want || lower(t).includes(want);
    const rows = (catalogue || [])
        .filter(t => t?.tag && has(t.tag))
        .map(t => ({ slug: String(t.tag), label: String(t.tag), count: t.count ?? null, matched: '', place: tagPlace(state, WY_TAG_KEYS, String(t.tag)) }))
        .sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.label.localeCompare(b.label));
    // a tag kept in the search but not in the catalogue still shows, to take it off
    for (const t of [...(state.tags || []), ...(state.notTags || [])]) {
        if (!rows.some(r => lower(r.slug) === lower(t)) && has(t)) rows.unshift({ slug: t, label: t, count: null, matched: '', place: tagPlace(state, WY_TAG_KEYS, t) });
    }
    return rows;
}

/** The sheet's actions. Words pick Best match, clearing them goes back; Enter matches the catalogue in any case. */
export function reduceWy(state, action, { catalogue = [] } = {}) {
    const tagFromText = (t) => {
        const typed = String(t ?? '').trim();
        if (!typed) return null;
        return (catalogue || []).find(c => c?.tag && lower(c.tag) === lower(typed))?.tag || typed;
    };
    const next = reduceCommon(state, action, { tagKeys: WY_TAG_KEYS, maxTags: MAX_TAGS, tagFromText });
    if (next === undefined) return state;
    if (action.type === 'set' && action.key === 'q') {
        const had = !!String(state.q ?? '').trim();
        const hasNow = !!String(action.value ?? '').trim();
        if (!had && hasNow && state.sort !== 'relevance') return { ...next, sort: 'relevance' };
        if (had && !hasNow && state.sort === 'relevance') return { ...next, sort: WY_DEFAULT_STATE.sort };
    }
    return next;
}
