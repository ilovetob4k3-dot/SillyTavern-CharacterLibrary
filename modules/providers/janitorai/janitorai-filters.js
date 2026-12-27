// JanitorAI's search as one state: what the filter sheet edits, what a saved search keeps, and the
// options for fetchJanitoraiCharacters. The site's panel (availability, sort, messages, tokens, proxy)
// and what its API takes besides: tags to leave out, and creators' own tags (free text), kept in the
// same lists as 'c:<text>'. The Following feed takes none of these but availability. Pure.

import { tagPlace } from '../filter-sheet/tag-groups.js';
import { num, reduceCommon, chipList } from '../filter-sheet/sheet-kit.js';

export const JA_TAG_KEYS = Object.freeze({ inc: 'tags', exc: 'notTags' });
const MAX_TAGS = 20;
const CUSTOM = 'c:';

export const JA_SORTS = [
    { value: 'popular', label: 'Popular' },
    { value: 'trending', label: 'Trending' },
    { value: 'trending24', label: 'Trending (24 hours)' },
    { value: 'latest', label: 'Latest' },
    { value: 'created', label: 'Creation date' },
    { value: 'relevance', label: 'Relevance' },
    { value: 'random', label: 'Random' },
];
export const JA_CONTENT = [
    { value: 'sfw', label: 'SFW only' },
    { value: 'all', label: 'All' },
    { value: 'nsfw', label: 'Limited only' },
];
export const JA_BOUND_MODES = [
    { value: 'gte', label: 'At least' },
    { value: 'lte', label: 'At most' },
];

export const JA_DEFAULT_STATE = Object.freeze({
    view: 'browse',
    q: '',
    sort: 'popular',
    tags: [],
    notTags: [],
    content: 'sfw',
    messagesMode: 'gte',
    messages: null,
    tokensMode: 'gte',
    tokens: null,
    proxy: false,
    hideOwned: false,
    hidePossible: false,
});

/** As janitorai-api.js's tagKey: catalogue names carry an emoji prefix ("👨 Male"). */
const keyOf = (s) => String(s || '').replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase();
const isCustom = (t) => t.startsWith(CUSTOM);
const text = (v) => (typeof v === 'string' ? v : '');
const has = (options, value) => options.some(o => o.value === value);

function tagList(list) {
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
        let t = raw == null ? '' : String(raw).trim();
        if (isCustom(t)) t = CUSTOM + t.slice(CUSTOM.length).trim().toLowerCase();
        if (!t || t === CUSTOM || (!isCustom(t) && !/^\d+$/.test(t)) || out.includes(t)) continue;
        out.push(t);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}

/** @returns {{ state: object, dropped: string[] }} */
export function normalizeJaState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = JA_DEFAULT_STATE;
    const dropped = [];
    const pick = (key, options) => {
        if (!(key in r)) return d[key];
        if (has(options, r[key])) return r[key];
        dropped.push(key);
        return d[key];
    };
    const state = {
        view: r.view === 'following' ? 'following' : 'browse',
        q: text(r.q),
        sort: pick('sort', JA_SORTS),
        tags: tagList(r.tags),
        notTags: tagList(r.notTags),
        content: pick('content', JA_CONTENT),
        messagesMode: has(JA_BOUND_MODES, r.messagesMode) ? r.messagesMode : d.messagesMode,
        messages: num(r.messages) || null,
        tokensMode: has(JA_BOUND_MODES, r.tokensMode) ? r.tokensMode : d.tokensMode,
        tokens: num(r.tokens) ? Math.min(num(r.tokens), 200000) : null,
        proxy: r.proxy === true,
        hideOwned: r.hideOwned === true,
        hidePossible: r.hidePossible === true,
    };
    return { state, dropped };
}

/**
 * The options for fetchJanitoraiCharacters (browse; the Following feed sends availability only).
 * @param {{ alsoExcludeIds?: number[] }} ctx the tags hidden everywhere in Settings, as ids
 */
export function jaFetchOpts(state, { alsoExcludeIds = [] } = {}) {
    const s = normalizeJaState(state).state;
    const ids = (list) => list.filter(t => !isCustom(t)).map(Number);
    const custom = (list) => list.filter(isCustom).map(t => t.slice(CUSTOM.length));
    const opts = {
        sort: s.sort,
        search: s.q.trim(),
        mode: s.content,
        tagIds: ids(s.tags),
        excludeTagIds: [...new Set([...ids(s.notTags), ...alsoExcludeIds.map(Number)])],
        customTags: custom(s.tags),
        excludeCustomTags: custom(s.notTags),
    };
    if (s.messages) Object.assign(opts, { messages: s.messages, messagesMode: s.messagesMode });
    if (s.tokens) Object.assign(opts, { tokens: s.tokens, tokensMode: s.tokensMode });
    if (s.proxy) opts.proxy = true;
    return opts;
}

const label = (options, value) => options.find(o => o.value === value)?.label ?? String(value);
const count = (n) => Number(n).toLocaleString('en-US');
const tagLabel = (t, tagName) => (isCustom(t) ? `${t.slice(CUSTOM.length)} (creators’ tag)` : tagName?.(t) || `Tag ${t}`);

/** @param {{ tagName?: (id: string) => string }} ctx the catalogue's names */
export function jaChips(state, { tagName } = {}) {
    const s = normalizeJaState(state).state;
    const { chips, add, off } = chipList(s);
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    const availability = () => {
        if (s.content === 'sfw') add('content', 'SFW only (default)', { content: 'all' }, 'default');
        else add('content', s.content === 'all' ? 'SFW and NSFW' : 'Limited only', { content: 'sfw' });
    };
    if (s.view === 'following') {
        // the feed takes availability only; CL hides owned and no-proxy cards itself
        if (s.content !== 'sfw') availability();
        off('proxy', 'Proxy allowed');
    } else {
        if (s.q.trim()) add('q', `“${s.q.trim()}”`, { q: '' });
        for (const t of s.tags) add(`tag:${t}`, `+ ${tagLabel(t, tagName)}`, without('tags', t), 'include');
        for (const t of s.notTags) add(`notTag:${t}`, `− ${tagLabel(t, tagName)}`, without('notTags', t), 'exclude');
        availability();
        if (s.messages) add('messages', `${s.messagesMode === 'gte' ? '≥' : '≤'} ${count(s.messages)} messages`, { messages: null });
        if (s.tokens) add('tokens', `${s.tokensMode === 'gte' ? '≥' : '≤'} ${count(s.tokens)} tokens`, { tokens: null });
        off('proxy', 'Proxy allowed');
        // Relevance is what typing words picks: not a choice in force
        if (s.sort !== JA_DEFAULT_STATE.sort && s.sort !== 'relevance') add('sort', label(JA_SORTS, s.sort), { sort: JA_DEFAULT_STATE.sort });
    }
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** The catalogue ({ id, name }) as chip rows by name, typed text narrowing it; creators' tags in the search first. */
export function jaTagRows(state, catalogue, typed = '') {
    const want = keyOf(String(typed ?? '').trim().replace(/^-/, ''));
    const place = (slug) => tagPlace(state, JA_TAG_KEYS, slug);
    const custom = [...(state.tags || []), ...(state.notTags || [])].filter(isCustom)
        .filter(t => !want || t.slice(CUSTOM.length).includes(want))
        .map(t => ({ slug: t, label: tagLabel(t), count: null, matched: '', place: place(t) }));
    const official = (catalogue || [])
        .filter(t => !want || keyOf(t.name).includes(want))
        .map(t => ({ slug: String(t.id), label: t.name, count: null, matched: '', place: place(String(t.id)) }))
        .sort((a, b) => keyOf(a.label).localeCompare(keyOf(b.label)));
    return [...custom, ...official];
}

/**
 * The sheet's actions. Words pick Relevance (a ranked sort over words narrows to what is ranking
 * now) and clearing them goes back to Popular; Enter takes catalogue names, anything else as a
 * creator's own tag.
 * @param {{ catalogue?: Array<{id: number, name: string}> }} ctx
 */
export function reduceJa(state, action, { catalogue = [] } = {}) {
    const tagFromText = (t) => {
        const k = keyOf(t);
        if (!k) return null;
        const hit = catalogue.find(c => keyOf(c.name) === k);
        return hit ? String(hit.id) : CUSTOM + String(t).trim().toLowerCase();
    };
    const next = reduceCommon(state, action, { tagKeys: JA_TAG_KEYS, maxTags: MAX_TAGS, tagFromText });
    if (next === undefined) return state;
    if (action.type === 'set' && action.key === 'q') {
        const had = !!String(state.q ?? '').trim();
        const hasNow = !!String(action.value ?? '').trim();
        if (!had && hasNow && state.sort !== 'relevance') return { ...next, sort: 'relevance' };
        if (had && !hasNow && state.sort === 'relevance') return { ...next, sort: JA_DEFAULT_STATE.sort };
    }
    return next;
}
