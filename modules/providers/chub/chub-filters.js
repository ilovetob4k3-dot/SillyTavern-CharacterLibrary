// Chub's search as one state: what the filter sheet edits, what a saved search keeps, and the search
// request it becomes. The site's own filters: sort and direction, time, tags (with "any of"), NSFW,
// NSFL and NSFW only, language, tokens, AI score, what a card must have, forks; CL's own: favorites,
// hide owned / possible matches, and the Browse / Following switch. Pure.

import { tagPlace } from '../filter-sheet/tag-groups.js';
import { num, cleanTags, reduceCommon, chipList } from '../filter-sheet/sheet-kit.js';

export const CHUB_TAG_KEYS = Object.freeze({ inc: 'tags', exc: 'notTags' });
const MAX_TAGS = 20;
export const CHUB_MIN_TOKENS = 50;

export const CHUB_SORTS = [
    { value: 'download_count', label: 'Downloads' },
    { value: 'trending', label: 'Trending' },
    { value: 'recent_hits', label: 'Recent hits' },
    { value: 'star_count', label: 'Stars' },
    { value: 'rating', label: 'Rating' },
    { value: 'n_favorites', label: 'Favorites' },
    { value: 'ai_rating', label: 'AI score' },
    { value: 'msgs_chat', label: 'Messages' },
    { value: 'chats_user', label: 'Chats' },
    { value: 'public_chats', label: 'Public chats' },
    { value: 'id', label: 'Newest' },
    { value: 'last_activity_at', label: 'Recently updated' },
    { value: 'n_tokens', label: 'Tokens' },
    { value: 'name', label: 'Name' },
    { value: 'random', label: 'Random' },
    { value: 'default', label: 'Chub’s own order' },
];
export const CHUB_DAYS = [
    { value: 0, label: 'Any time' },
    { value: 1, label: 'Past day' },
    { value: 7, label: 'Past week' },
    { value: 30, label: 'Past month' },
    { value: 365, label: 'Past year' },
];
/** The Following feed's own sort (done in CL, on the cards the feed brought). */
export const CHUB_TIMELINE_SORTS = [
    { value: 'newest', label: 'Newest created' },
    { value: 'updated', label: 'Recently updated' },
    { value: 'oldest', label: 'Oldest first' },
    { value: 'name_asc', label: 'Name A–Z' },
    { value: 'name_desc', label: 'Name Z–A' },
    { value: 'downloads', label: 'Most downloads' },
    { value: 'favorites', label: 'Most favorites' },
    { value: 'rating', label: 'Top rated' },
];
/** What the Following feed can filter on (the cards it brought carry these). */
export const CHUB_TIMELINE_NEEDS = ['images', 'lore', 'greetings'];

export const CHUB_CONTENT = [
    { value: 'sfw', label: 'SFW only' },
    { value: 'nsfw', label: 'With NSFW' },
    { value: 'nsfwOnly', label: 'NSFW only' },
];
export const CHUB_LANGUAGES = [
    ['', 'Any language'], ['en-us', 'English'], ['es', 'Spanish'], ['cmn', 'Chinese'], ['pt', 'Portuguese'], ['ru', 'Russian'],
    ['de', 'German'], ['ja', 'Japanese'], ['fr-fr', 'French'], ['it', 'Italian'], ['id', 'Indonesian'], ['ko', 'Korean'],
    ['ro', 'Romanian'], ['nl', 'Dutch'], ['vi', 'Vietnamese'], ['fi', 'Finnish'], ['hu', 'Hungarian'], ['ar', 'Arabic'],
    ['pl', 'Polish'], ['eu', 'Basque'], ['ca', 'Catalan'], ['sk', 'Slovak'], ['sr', 'Serbian'], ['tr', 'Turkish'],
    ['lt', 'Lithuanian'], ['bg', 'Bulgarian'],
].map(([value, label]) => ({ value, label }));

/** What a card must have: state key, request parameter, chip. */
export const CHUB_NEEDS = [
    ['images', 'require_images', 'Has images'],
    ['lore', 'require_lore', 'Has a lorebook'],
    ['loreEmbedded', 'require_lore_embedded', 'Embedded lorebook'],
    ['loreLinked', 'require_lore_linked', 'Linked lorebook'],
    ['greetings', 'require_alternate_greetings', 'Alternate greetings'],
    ['examples', 'require_example_dialogues', 'Example dialogues'],
    ['customPrompt', 'require_custom_prompt', 'Custom prompt'],
    ['expressions', 'require_expressions', 'Expressions'],
];

export const CHUB_DEFAULT_STATE = Object.freeze({
    view: 'browse',
    timelineSort: 'newest',
    q: '',
    sort: 'download_count',
    asc: false,
    days: 7,
    tags: [],
    notTags: [],
    anyTag: false,
    content: 'sfw',
    nsfl: true,
    language: '',
    minTokens: CHUB_MIN_TOKENS,
    maxTokens: null,
    minAiRating: null,
    ...Object.fromEntries(CHUB_NEEDS.map(([k]) => [k, false])),
    forks: true,
    favorites: false,
    hideOwned: false,
    hidePossible: false,
});

/** CL's old Discovery presets, read as sort and time. */
const PRESETS = {
    trending: { sort: 'trending', days: 0 }, popular_week: { sort: 'download_count', days: 7 },
    popular_month: { sort: 'download_count', days: 30 }, popular_year: { sort: 'download_count', days: 365 },
    popular_all: { sort: 'download_count', days: 0 }, rated_week: { sort: 'star_count', days: 7 },
    rated_all: { sort: 'star_count', days: 0 }, newest: { sort: 'id', days: 30 },
    updated: { sort: 'last_activity_at', days: 0 }, recent_hits: { sort: 'recent_hits', days: 0 }, random: { sort: 'random', days: 0 },
};
export const chubPresetState = (name) => (PRESETS[name] ? { ...PRESETS[name] } : null);

const text = (v) => (typeof v === 'string' ? v : '');
const tagList = (list) => cleanTags((Array.isArray(list) ? list : []).map(t => String(t ?? '').trim().toLowerCase()), MAX_TAGS);
const has = (options, value) => options.some(o => o.value === value);

/** @returns {{ state: object, dropped: string[] }} */
export function normalizeChubState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = CHUB_DEFAULT_STATE;
    const dropped = [];
    const pick = (key, options, label = key) => {
        if (!(key in r)) return d[key];
        if (has(options, r[key])) return r[key];
        dropped.push(label);
        return d[key];
    };
    const ai = num(r.minAiRating);
    const state = {
        view: r.view === 'timeline' ? 'timeline' : 'browse',
        timelineSort: has(CHUB_TIMELINE_SORTS, r.timelineSort) ? r.timelineSort : d.timelineSort,
        q: text(r.q),
        sort: pick('sort', CHUB_SORTS),
        asc: r.asc === true,
        // a select sends the days as text
        days: 'days' in r && has(CHUB_DAYS, Number(r.days)) ? Number(r.days) : pick('days', CHUB_DAYS, 'time'),
        tags: tagList(r.tags),
        notTags: tagList(r.notTags),
        anyTag: r.anyTag === true,
        content: pick('content', CHUB_CONTENT),
        nsfl: r.nsfl !== false,
        language: pick('language', CHUB_LANGUAGES),
        minTokens: 'minTokens' in r ? num(r.minTokens) : d.minTokens,
        maxTokens: num(r.maxTokens),
        minAiRating: ai == null || ai === 0 ? null : Math.min(ai, 100),
        ...Object.fromEntries(CHUB_NEEDS.map(([k]) => [k, r[k] === true])),
        forks: r.forks !== false,
        favorites: r.favorites === true,
        hideOwned: r.hideOwned === true,
        hidePossible: r.hidePossible === true,
    };
    return { state, dropped };
}

const hasWords = (s) => !!String(s.q ?? '').trim();

/** Chub ignores a minimum AI score for trending, Recent hits and a week or less of time. */
export function chubAiRatingApplies(state, { author } = {}) {
    if (author) return true;
    if (state.sort === 'trending') return false;
    if (hasWords(state)) return true; // words drop the time window and Recent hits' list
    return state.sort !== 'recent_hits' && !(state.days > 0 && state.days <= 14);
}

/**
 * The query string for Chub's /search.
 * @param {{ page: number, author?: string, authorSort?: string, alsoExclude?: string[] }} ctx
 *   author: a creator's page (their own sort, all of their time); alsoExclude: tags hidden everywhere
 */
export function chubParams(state, { page = 1, author = '', authorSort = 'id', alsoExclude = [] } = {}) {
    const s = normalizeChubState(state).state;
    const p = new URLSearchParams();
    const nsfw = s.content !== 'sfw';
    p.set('first', '48');
    p.set('page', String(page));
    p.set('nsfw', String(nsfw));
    p.set('nsfl', String(nsfw && s.nsfl));
    if (s.content === 'nsfwOnly') p.set('nsfw_only', 'true');
    p.set('include_forks', String(s.forks));
    p.set('venus', 'false');
    p.set('count', 'true');
    if (hasWords(s)) p.set('search', s.q.trim());
    const listed = s.sort !== 'default' && s.sort !== 'recent_hits';
    if (author) {
        p.set('username', author);
        p.set('sort', authorSort);
    } else {
        if (listed) p.set('sort', s.sort);
        // words look through all time, as Chub's own search does
        if (!hasWords(s)) {
            if (s.sort === 'recent_hits') p.set('special_mode', 'newcomer');
            if (s.days > 0) p.set('max_days_ago', String(s.days));
        }
    }
    if (s.asc) p.set('asc', 'true');
    for (const [key, param] of CHUB_NEEDS) if (s[key]) p.set(param, 'true');
    if (s.tags.length) p.set('topics', s.tags.join(','));
    if (s.anyTag && s.tags.length > 1) p.set('inclusive_or', 'true');
    const exclude = [...s.notTags];
    for (const t of alsoExclude) if (!exclude.includes(t)) exclude.push(t);
    if (exclude.length) p.set('excludetopics', exclude.join(','));
    if (s.minTokens != null) p.set('min_tokens', String(s.minTokens));
    if (s.maxTokens != null) p.set('max_tokens', String(s.maxTokens));
    if (s.language) p.set('language', s.language);
    if (s.minAiRating && chubAiRatingApplies(s, { author })) p.set('min_ai_rating', String(s.minAiRating));
    return p;
}

const label = (options, value) => options.find(o => o.value === value)?.label ?? String(value);
const count = (n) => Number(n).toLocaleString('en-US');

/** What is in force, as chips; Chub's own defaults are marked as defaults. */
export function chubChips(state, { author } = {}) {
    const s = normalizeChubState(state).state;
    const d = CHUB_DEFAULT_STATE;
    const { chips, add, off } = chipList(s);
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    if (s.view === 'timeline') return timelineChips(s, { add, off, without, chips });
    if (hasWords(s)) add('q', `“${s.q.trim()}”`, { q: '' });
    for (const t of s.tags) add(`tag:${t}`, `+ ${t}`, without('tags', t), 'include');
    if (s.anyTag && s.tags.length > 1) add('anyTag', 'Any of the + tags', { anyTag: false });
    for (const t of s.notTags) add(`notTag:${t}`, `− ${t}`, without('notTags', t), 'exclude');
    if (s.sort !== d.sort) add('sort', label(CHUB_SORTS, s.sort), { sort: d.sort });
    off('asc', 'Ascending');
    if (s.days === d.days) add('days', 'Past week (default)', { days: 0 }, 'default');
    else add('days', label(CHUB_DAYS, s.days), { days: d.days });
    if (s.content === 'sfw') add('content', 'SFW only (default)', { content: 'nsfw' }, 'default');
    else add('content', s.content === 'nsfw' ? 'NSFW shown' : 'NSFW only', { content: 'sfw' });
    if (s.content !== 'sfw' && !s.nsfl) add('nsfl', 'No NSFL', { nsfl: true });
    if (s.language) add('language', label(CHUB_LANGUAGES, s.language), { language: '' });
    if (s.minTokens === CHUB_MIN_TOKENS) add('minTokens', `Under ${CHUB_MIN_TOKENS} tokens hidden (default)`, { minTokens: null }, 'default');
    else add('minTokens', s.minTokens == null ? `Under ${CHUB_MIN_TOKENS} tokens shown` : `≥ ${count(s.minTokens)} tokens`, { minTokens: CHUB_MIN_TOKENS });
    if (s.maxTokens != null) add('maxTokens', `≤ ${count(s.maxTokens)} tokens`, { maxTokens: null });
    if (s.minAiRating) add('minAiRating', `AI score ≥ ${s.minAiRating}${chubAiRatingApplies(s, { author }) ? '' : ' (not with this sort and time)'}`, { minAiRating: null });
    for (const [key, , chip] of CHUB_NEEDS) off(key, chip);
    if (!s.forks) add('forks', 'No forks', { forks: true });
    off('favorites', 'My favorites');
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** The Following feed: only what it filters on (its sort, words, tags, NSFW, three must-haves, CL's own). */
function timelineChips(s, { add, off, without, chips }) {
    if (hasWords(s)) add('q', `“${s.q.trim()}”`, { q: '' });
    for (const t of s.tags) add(`tag:${t}`, `+ ${t}`, without('tags', t), 'include');
    for (const t of s.notTags) add(`notTag:${t}`, `− ${t}`, without('notTags', t), 'exclude');
    if (s.timelineSort !== CHUB_DEFAULT_STATE.timelineSort) add('timelineSort', label(CHUB_TIMELINE_SORTS, s.timelineSort), { timelineSort: CHUB_DEFAULT_STATE.timelineSort });
    if (s.content !== 'sfw') add('content', 'NSFW shown', { content: 'sfw' });
    for (const [key, , chip] of CHUB_NEEDS) if (CHUB_TIMELINE_NEEDS.includes(key)) off(key, chip);
    off('favorites', 'My favorites');
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/**
 * Tag chips: for typed text, the catalogue's matches and then the tags Chub found for it; otherwise
 * the catalogue by count. A tag kept in the search shows either way, to take it off.
 * @param {Array<{name: string, title?: string, count?: number}>|null} catalogue
 * @param {Array<{name: string, title?: string, count?: number}>} found  Chub's answer for the typed text
 */
export function chubTagRows(state, catalogue, typed = '', found = []) {
    const want = String(typed ?? '').trim().replace(/^-/, '').trim().toLowerCase();
    const seen = new Set();
    const rows = [];
    const push = (t) => {
        const slug = String(t?.name ?? '').toLowerCase();
        if (!slug || seen.has(slug)) return;
        seen.add(slug);
        rows.push({ slug, label: t.title || slug, count: t.count ?? null, matched: '', place: tagPlace(state, CHUB_TAG_KEYS, slug) });
    };
    const fromCatalogue = (catalogue || []).filter(t => !want || String(t.name).toLowerCase().includes(want) || String(t.title || '').toLowerCase().includes(want))
        .sort((a, b) => (b.count ?? -1) - (a.count ?? -1));
    fromCatalogue.forEach(push);
    if (want) (found || []).forEach(push);
    for (const t of [...(state.tags || []), ...(state.notTags || [])]) {
        if (!seen.has(t) && (!want || t.includes(want))) rows.unshift({ slug: t, label: t, count: null, matched: '', place: tagPlace(state, CHUB_TAG_KEYS, t) });
    }
    return rows;
}

export function reduceChub(state, action) {
    const next = reduceCommon(state, action, { tagKeys: CHUB_TAG_KEYS, maxTags: MAX_TAGS, tagFromText: (t) => t.trim().toLowerCase() || null });
    return next === undefined ? state : next;
}
