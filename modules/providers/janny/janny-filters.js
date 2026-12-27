// JannyAI's search as one state: what the filter sheet edits, what a saved search keeps, and the
// Meilisearch query it becomes. The index takes more than the site's own panel offers (any-of tags,
// tags to leave out, a created date, permanent tokens, names only, every word); the sheet offers it.
// Pure: no DOM, no network.

import { TAG_MAP } from './janny-tags.js';
import { tagPlace } from '../filter-sheet/tag-groups.js';
import { ANY_DATE, normalizeDate, dateBounds, dateText, num, cleanTags, reduceCommon, chipList } from '../filter-sheet/sheet-kit.js';

export const JANNY_TAG_KEYS = Object.freeze({ inc: 'tags', exc: 'notTags', groups: 'anyTags' });
const MAX_TAGS = 20;
/** Cards under this many tokens are hidden unless asked for: the site's own floor. */
export const JANNY_MIN_TOKENS = 29;

export const JANNY_SORTS = [
    { value: 'relevant', label: 'Relevant' },
    { value: 'newest', label: 'Latest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'tokens_desc', label: 'Most tokens' },
    { value: 'tokens_asc', label: 'Fewest tokens' },
    { value: 'perm_desc', label: 'Most permanent tokens' },
    { value: 'perm_asc', label: 'Fewest permanent tokens' },
    { value: 'name_asc', label: 'Name A–Z' },
    { value: 'name_desc', label: 'Name Z–A' },
];
const SORT_INDEX = {
    newest: ['createdAtStamp:desc'], oldest: ['createdAtStamp:asc'],
    tokens_desc: ['totalToken:desc'], tokens_asc: ['totalToken:asc'],
    perm_desc: ['permanentToken:desc'], perm_asc: ['permanentToken:asc'],
    name_asc: ['name:asc'], name_desc: ['name:desc'],
};
export const JANNY_CONTENT = [
    { value: 'all', label: 'All' },
    { value: 'sfw', label: 'SFW only' },
    { value: 'nsfw', label: 'NSFW only' },
];

export const JANNY_DEFAULT_STATE = Object.freeze({
    q: '',
    author: '',
    sort: 'newest',
    nameOnly: false,
    allWords: false,
    tags: [],
    notTags: [],
    anyTags: [],
    content: 'sfw',
    lowQuality: false,
    minTokens: JANNY_MIN_TOKENS,
    maxTokens: null,
    minPermanent: null,
    maxPermanent: null,
    created: ANY_DATE,
    hideOwned: false,
    hidePossible: false,
});

const known = (id) => Object.prototype.hasOwnProperty.call(TAG_MAP, id);
export const jannyTagName = (id) => TAG_MAP[id] || `Tag ${id}`;
const text = (v) => (typeof v === 'string' ? v : '');
const bool = (v) => v === true;

/**
 * Any stored or typed state as a full, valid one.
 * @returns {{ state: object, dropped: string[] }} dropped: what was there but could not be used
 */
export function normalizeJannyState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = JANNY_DEFAULT_STATE;
    const dropped = [];
    const pick = (key, options) => {
        if (!(key in r)) return d[key];
        if (options.some(o => o.value === r[key])) return r[key];
        dropped.push(key);
        return d[key];
    };
    const tagList = (list) => cleanTags(list, MAX_TAGS).filter(id => known(id) || (dropped.push(`tag ${id}`), false));
    const state = {
        q: text(r.q),
        author: text(r.author).trim(),
        sort: pick('sort', JANNY_SORTS),
        nameOnly: bool(r.nameOnly),
        allWords: bool(r.allWords),
        tags: tagList(r.tags),
        notTags: tagList(r.notTags),
        anyTags: (Array.isArray(r.anyTags) ? r.anyTags : []).map(tagList).filter(g => g.length > 1),
        content: pick('content', JANNY_CONTENT),
        lowQuality: bool(r.lowQuality),
        minTokens: 'minTokens' in r ? num(r.minTokens) : d.minTokens,
        maxTokens: num(r.maxTokens),
        minPermanent: num(r.minPermanent),
        maxPermanent: num(r.maxPermanent),
        created: normalizeDate(r.created),
        hideOwned: bool(r.hideOwned),
        hidePossible: bool(r.hidePossible),
    };
    return { state, dropped };
}

const seconds = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / 1000;
const hasWords = (s) => !!String(s.q ?? '').trim();

/** The Meilisearch query for one state: search text, filters (an inner list is any-of), sort. */
export function jannyQuery(state, today = new Date()) {
    const s = normalizeJannyState(state).state;
    const filters = [];
    if (s.minTokens != null) filters.push(`totalToken >= ${s.minTokens}`);
    if (s.maxTokens != null) filters.push(`totalToken <= ${s.maxTokens}`);
    if (s.minPermanent != null) filters.push(`permanentToken >= ${s.minPermanent}`);
    if (s.maxPermanent != null) filters.push(`permanentToken <= ${s.maxPermanent}`);
    if (s.content === 'sfw') filters.push('isNsfw = false');
    if (s.content === 'nsfw') filters.push('isNsfw = true');
    if (!s.lowQuality) filters.push('isLowQuality = false');
    for (const t of s.tags) filters.push(`tagIds = ${t}`);
    for (const t of s.notTags) filters.push(`NOT tagIds = ${t}`);
    for (const g of s.anyTags) filters.push(g.map(t => `tagIds = ${t}`));
    const { after, before } = dateBounds(s.created, today);
    if (after) filters.push(`createdAtStamp >= ${seconds(after)}`);
    if (before) filters.push(`createdAtStamp < ${seconds(before) + 86400}`); // through the end of that day
    // Relevant needs words to rank by; until then the newest come first
    const sort = s.sort === 'relevant' ? (hasWords(s) ? [] : SORT_INDEX.newest) : SORT_INDEX[s.sort];
    const query = { search: s.author || s.q, filters, sort };
    if (s.nameOnly) query.attributesToSearchOn = ['name'];
    if (s.allWords) query.matchingStrategy = 'all';
    return query;
}

/** The search's real size: totalHits stops at 4000, the NSFW facet counts everything. */
export function jannyCount(result) {
    if (!result) return null;
    const nsfw = result.facetDistribution?.isNsfw;
    if (nsfw && typeof nsfw === 'object') return Object.values(nsfw).reduce((a, b) => a + (Number(b) || 0), 0);
    return result.totalHits ?? null;
}

const label = (options, value) => options.find(o => o.value === value)?.label || value;
const count = (n) => Number(n).toLocaleString('en-US');

/** What is in force, as chips; the site's own defaults are marked as defaults. */
export function jannyChips(state) {
    const s = normalizeJannyState(state).state;
    const { chips, add, off } = chipList(s);
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    if (hasWords(s)) {
        const how = [s.nameOnly && 'names only', s.allWords && 'every word'].filter(Boolean).join(', ');
        add('q', `“${s.q.trim()}”${how ? ` (${how})` : ''}`, { q: '' });
    }
    if (s.author) add('author', `By ${s.author}`, { author: '' }, 'include');
    for (const t of s.tags) add(`tag:${t}`, `+ ${jannyTagName(t)}`, without('tags', t), 'include');
    s.anyTags.forEach((g, i) => add(`group:${i}`, `Any of ${g.map(jannyTagName).join(' or ')}`, { anyTags: s.anyTags.filter((_, n) => n !== i) }, 'include'));
    for (const t of s.notTags) add(`notTag:${t}`, `− ${jannyTagName(t)}`, without('notTags', t), 'exclude');
    if (s.content === 'sfw') add('content', 'SFW only (default)', { content: 'all' }, 'default');
    else add('content', s.content === 'all' ? 'SFW and NSFW' : 'NSFW only', { content: 'sfw' });
    if (s.lowQuality) add('lowQuality', 'Low quality shown', { lowQuality: false });
    else add('lowQuality', 'Low quality hidden (default)', { lowQuality: true }, 'default');
    if (s.minTokens === JANNY_MIN_TOKENS) add('minTokens', `Under ${JANNY_MIN_TOKENS} tokens hidden (default)`, { minTokens: null }, 'default');
    else add('minTokens', s.minTokens == null ? `Under ${JANNY_MIN_TOKENS} tokens shown` : `≥ ${count(s.minTokens)} tokens`, { minTokens: JANNY_MIN_TOKENS });
    if (s.maxTokens != null) add('maxTokens', `≤ ${count(s.maxTokens)} tokens`, { maxTokens: null });
    if (s.minPermanent != null) add('minPermanent', `≥ ${count(s.minPermanent)} permanent tokens`, { minPermanent: null });
    if (s.maxPermanent != null) add('maxPermanent', `≤ ${count(s.maxPermanent)} permanent tokens`, { maxPermanent: null });
    const created = dateText('Created', s.created);
    if (created) add('created', created, { created: ANY_DATE });
    // Relevant is what typing words picks, and without words it runs as Latest: neither is a choice in force
    if (s.sort !== 'newest' && s.sort !== 'relevant') add('sort', label(JANNY_SORTS, s.sort), { sort: 'newest' });
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** Every tag as a chip row: those with cards first, by how many, then by name; typed text narrows them. */
export function jannyTagRows(state, facets, typed = '') {
    const want = String(typed ?? '').trim().replace(/^-/, '').trim().toLowerCase();
    const counts = facets || {};
    return Object.entries(TAG_MAP)
        .filter(([, name]) => !want || name.toLowerCase().includes(want))
        .map(([id, name]) => ({ slug: id, label: name, count: counts[id] ?? null, matched: '', place: tagPlace(state, JANNY_TAG_KEYS, id) }))
        .sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.label.localeCompare(b.label));
}

const tagFromText = (t) => {
    const want = String(t).trim().toLowerCase();
    return Object.entries(TAG_MAP).find(([, name]) => name.toLowerCase() === want)?.[0] ?? null;
};

/** The sheet's actions on this state, less the screen-only ones its own reduceUi takes. */
export function reduceJanny(state, action) {
    const next = reduceCommon(state, action, { tagKeys: JANNY_TAG_KEYS, maxTags: MAX_TAGS, tagFromText });
    if (next === undefined) return state;
    if (action.type === 'set' && action.key === 'q') {
        // as on the site: words rank by relevance, no words by date
        const had = !!String(state.q ?? '').trim();
        const has = !!String(action.value ?? '').trim();
        if (!had && has && state.sort === 'newest') return { ...next, sort: 'relevant' };
        if (had && !has && state.sort === 'relevant') return { ...next, sort: 'newest' };
    }
    return next;
}
