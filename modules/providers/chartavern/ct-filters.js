// CharacterTavern's search as one state: what the filter sheet edits, what a saved search keeps, and
// the search request it becomes. The site's own filters: sort, tags to have and to leave out (it has
// no any-of), a length preset or exact tokens, lorebook, original characters. NSFW needs a signed-in
// account; the state keeps the wish and the browse view knows whether it can be honoured. Pure.

import { CT_SORT_OPTIONS, ctSort } from './chartavern-sort.js';
import { tagPlace } from '../filter-sheet/tag-groups.js';
import { num, cleanTags, reduceCommon, chipList } from '../filter-sheet/sheet-kit.js';

export const CT_TAG_KEYS = Object.freeze({ inc: 'tags', exc: 'notTags' });
const MAX_TAGS = 20;

export const CT_SORTS = Object.entries(CT_SORT_OPTIONS).map(([value, label]) => ({ value, label }));

/** The site's length presets, in tokens. */
export const CT_LENGTHS = [
    { value: 'any', label: 'Any length' },
    { value: 'tiny', label: 'Tiny (under 500)', min: null, max: 500 },
    { value: 'small', label: 'Small (500–1K)', min: 500, max: 1000 },
    { value: 'medium', label: 'Medium (1K–2K)', min: 1000, max: 2000 },
    { value: 'large', label: 'Large (2K–4K)', min: 2000, max: 4000 },
    { value: 'huge', label: 'Huge (4K and up)', min: 4000, max: null },
    { value: 'custom', label: 'Exact tokens' },
];
const LENGTH_CHIP = { tiny: 'Tiny (under 500 tokens)', small: 'Small (500–1K tokens)', medium: 'Medium (1K–2K tokens)', large: 'Large (2K–4K tokens)', huge: 'Huge (4K+ tokens)' };

export const CT_DEFAULT_STATE = Object.freeze({
    q: '',
    author: '',
    sort: 'popular',
    tags: [],
    notTags: [],
    minTokens: null,
    maxTokens: null,
    hasLorebook: false,
    isOC: false,
    nsfw: false,
    hideOwned: false,
    hidePossible: false,
});

const text = (v) => (typeof v === 'string' ? v : '');
const tagList = (list) => cleanTags((Array.isArray(list) ? list : []).map(t => String(t ?? '').trim().toLowerCase()), MAX_TAGS);

/** @returns {{ state: object, dropped: string[] }} */
export function normalizeCtState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const dropped = [];
    let sort = CT_DEFAULT_STATE.sort;
    if ('sort' in r) {
        const known = ctSort(r.sort);
        // ctSort answers "best" for a name it does not know; only a real "best" stays
        if (known !== 'best' || r.sort === 'best') sort = known;
        else dropped.push('sort');
    }
    const state = {
        q: text(r.q),
        author: text(r.author).trim(),
        sort,
        tags: tagList(r.tags),
        notTags: tagList(r.notTags),
        minTokens: num(r.minTokens),
        maxTokens: num(r.maxTokens),
        hasLorebook: r.hasLorebook === true,
        isOC: r.isOC === true,
        nsfw: r.nsfw === true,
        hideOwned: r.hideOwned === true,
        hidePossible: r.hidePossible === true,
    };
    return { state, dropped };
}

/** Which preset the numbers make, or 'custom'. */
export function ctLengthOf(state) {
    const { minTokens = null, maxTokens = null } = state || {};
    if (minTokens == null && maxTokens == null) return 'any';
    return CT_LENGTHS.find(l => 'min' in l && l.min === minTokens && l.max === maxTokens)?.value || 'custom';
}

/**
 * The options for searchCards (chartavern-api.js).
 * @param {{ nsfw: boolean, alsoExclude?: string[] }} ctx  nsfw: whether it can be shown now;
 *   alsoExclude: the tags hidden everywhere in Settings
 */
export function ctSearchOpts(state, { nsfw, alsoExclude = [] }) {
    const s = normalizeCtState(state).state;
    const opts = { query: s.q.trim(), sort: s.sort, nsfw: !!nsfw };
    if (s.tags.length) opts.tags = s.tags.join(',');
    const exclude = [...s.notTags];
    for (const t of alsoExclude) if (!exclude.includes(t)) exclude.push(t);
    if (exclude.length) opts.excludeTags = exclude.join(',');
    if (s.minTokens != null) opts.minimumTokens = s.minTokens;
    if (s.maxTokens != null) opts.maximumTokens = s.maxTokens;
    if (s.hasLorebook) opts.hasLorebook = true;
    if (s.isOC) opts.isOC = true;
    return opts;
}

const count = (n) => Number(n).toLocaleString('en-US');

/** @param {{ signedIn?: boolean }} ctx whether NSFW can be shown now */
export function ctChips(state, { signedIn } = {}) {
    const s = normalizeCtState(state).state;
    const { chips, add, off } = chipList(s);
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    if (s.q.trim()) add('q', `“${s.q.trim()}”`, { q: '' });
    if (s.author) add('author', `By ${s.author}`, { author: '' }, 'include');
    for (const t of s.tags) add(`tag:${t}`, `+ ${t}`, without('tags', t), 'include');
    for (const t of s.notTags) add(`notTag:${t}`, `− ${t}`, without('notTags', t), 'exclude');
    const length = ctLengthOf(s);
    if (LENGTH_CHIP[length]) add('length', LENGTH_CHIP[length], { minTokens: null, maxTokens: null });
    else if (length === 'custom') {
        const parts = [s.minTokens != null && `≥ ${count(s.minTokens)}`, s.maxTokens != null && `≤ ${count(s.maxTokens)}`].filter(Boolean);
        add('length', `${parts.join(' and ')} tokens`, { minTokens: null, maxTokens: null });
    }
    off('hasLorebook', 'Has a lorebook');
    off('isOC', 'Original characters');
    if (s.nsfw) add('nsfw', signedIn ? 'NSFW shown' : 'NSFW: sign in to see it', { nsfw: false });
    else add('nsfw', 'SFW only (default)', { nsfw: true }, 'default');
    if (s.sort !== CT_DEFAULT_STATE.sort) add('sort', CT_SORT_OPTIONS[s.sort] || s.sort, { sort: CT_DEFAULT_STATE.sort });
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** The catalogue ({ tag, count }) as chip rows, most used first; typed text narrows it. */
export function ctTagRows(state, catalogue, typed = '') {
    const want = String(typed ?? '').trim().replace(/^-/, '').trim().toLowerCase();
    const rows = (catalogue || [])
        .filter(t => t?.tag && (!want || String(t.tag).toLowerCase().includes(want)))
        .map(t => ({ slug: String(t.tag), label: String(t.tag), count: t.count ?? null, matched: '', place: tagPlace(state, CT_TAG_KEYS, String(t.tag)) }))
        .sort((a, b) => (b.count ?? -1) - (a.count ?? -1) || a.label.localeCompare(b.label));
    // a tag kept in the search but not in the catalogue still shows, to take it off
    for (const t of [...(state.tags || []), ...(state.notTags || [])]) {
        if (!rows.some(r => r.slug === t) && (!want || t.includes(want))) rows.unshift({ slug: t, label: t, count: null, matched: '', place: tagPlace(state, CT_TAG_KEYS, t) });
    }
    return rows;
}

/** The sheet's actions; 'length' sets both token boxes from a preset. */
export function reduceCt(state, action) {
    if (action.type === 'set' && action.key === 'length') {
        const preset = CT_LENGTHS.find(l => l.value === action.value);
        if (!preset || preset.value === 'custom') return state;
        return { ...state, minTokens: preset.min ?? null, maxTokens: preset.max ?? null };
    }
    const next = reduceCommon(state, action, { tagKeys: CT_TAG_KEYS, maxTags: MAX_TAGS, tagFromText: (t) => t.trim().toLowerCase() || null });
    return next === undefined ? state : next;
}
