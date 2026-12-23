// The cardex filter sheet's state logic: normalising and migration, request, chips and sheet actions.
// Pure (node-testable). cardex-api.js and this module may import each other, so neither uses the
// other's exports at module top level.

import {
    CARDEX_SOURCES, CARDEX_SORTS, CARDEX_KINDS, CARDEX_NSFW, cardexTagSlug, cardexOriginOf, encodeValue,
} from './cardex-api.js';
import { applyTagOp, tagPlace } from '../filter-sheet/tag-groups.js';
import { realChipCount } from '../filter-sheet/sheet-model.js';

/** @typedef {import('../filter-sheet/sheet-model.js').Chip} Chip */

export const CARDEX_DEFAULT_STATE = Object.freeze({
    q: '', mode: 'fts', fields: Object.freeze(['name', 'description', 'character', 'lorebook']), sort: 'newest',
    tags: Object.freeze([]), anyTags: Object.freeze([]), notTags: Object.freeze([]),
    authors: Object.freeze([]), authorMode: 'any', source: Object.freeze([]), notSource: Object.freeze([]),
    chubVerified: false, chubRecommended: false, nsfw: 'include', kind: 'both', minTokens: 300, maxTokens: null,
    added: Object.freeze({ preset: 'any', from: '', to: '' }), created: Object.freeze({ preset: 'any', from: '', to: '' }),
    excludeForks: false, hasCover: true, deletedAll: false, deletedSome: false,
    hideOwned: false, hidePossible: false,
});

const TAG_KEYS = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const FLAGS = ['chubVerified', 'chubRecommended', 'excludeForks', 'deletedAll', 'deletedSome', 'hideOwned', 'hidePossible'];
const PRESET_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const PRESETS = ['any', ...Object.keys(PRESET_DAYS), 'custom'];
const FIELD_LABELS = { name: 'Name', description: 'Tagline and description', character: 'Character definition', lorebook: 'Lorebook, creator and tags' };
const MAX_TAGS = 20;
const MAX_AUTHORS = 20;
const MAX_PAGE = 417;
const MAX_SEMANTIC_PAGE = 10;

const labelOf = (list, value) => list.find(o => o.value === value)?.label ?? value;

// "," and "|" separate tags and groups in cardex's query: a comma splits a tag, a bar is removed
const tagSlugs = (text) => String(text ?? '').replace(/\|/g, '').split(',').map(cardexTagSlug).filter(Boolean);

// cardex answers a semantic search without words with nothing, so that one is a text search
const isSemantic = (s) => s.mode === 'semantic' && !!s.q;

/**
 * A stored, typed or v1 search made safe: every key of the default state, no others (`_ui` goes too).
 * @returns {{state: object, dropped: string[]}} `dropped` names the keys that held something unusable
 */
export function normalizeCardexState(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const dropped = new Set();
    const given = (v) => v !== undefined && v !== null && v !== '';
    const array = (key) => {
        if (Array.isArray(r[key])) return r[key];
        if (given(r[key])) dropped.add(key);
        return [];
    };
    const oneOf = (key, values) => {
        if (values.includes(r[key])) return r[key];
        if (given(r[key])) dropped.add(key);
        return CARDEX_DEFAULT_STATE[key];
    };
    const tokens = (key) => {
        if (!given(r[key])) return CARDEX_DEFAULT_STATE[key];
        const n = Number(r[key]);
        if (Number.isFinite(n) && n >= 0) return Math.floor(n);
        dropped.add(key);
        return CARDEX_DEFAULT_STATE[key];
    };
    const sourceList = (key) => {
        const known = new Set(CARDEX_SOURCES.map(s => s.value));
        const list = array(key);
        if (list.some(v => !known.has(v))) dropped.add(key);
        return [...new Set(list.filter(v => known.has(v)))];
    };

    const q = String(r.q ?? '').trim().slice(0, 500);
    const mode = oneOf('mode', ['fts', 'semantic']);
    const allFields = CARDEX_DEFAULT_STATE.fields;
    // no box checked is how cardex reads a missing `fields`: every field, so that is what is kept
    const chosenFields = Array.isArray(r.fields) ? allFields.filter(f => r.fields.includes(f)) : [];
    const fields = chosenFields.length ? chosenFields : [...allFields];
    if (given(r.fields) && !(Array.isArray(r.fields) && r.fields.every(f => allFields.includes(f)))) dropped.add('fields');
    const sort = oneOf('sort', CARDEX_SORTS.map(s => s.value));

    // a tag keeps its first place and slug only: must-have, then the groups, then must-not
    const seen = new Set();
    let room = MAX_TAGS;
    const take = (key, list) => {
        const out = [];
        for (const slug of (Array.isArray(list) ? list : []).flatMap(tagSlugs)) {
            if (seen.has(cardexTagKey(slug))) continue;
            if (!room) { dropped.add(key); break; }
            seen.add(cardexTagKey(slug));
            out.push(slug);
            room--;
        }
        return out;
    };
    const tags = take('tags', array('tags'));
    const anyTags = [];
    for (const members of array('anyTags')) {
        const group = take('anyTags', members);
        if (group.length > 1) anyTags.push(group);
        else tags.push(...group); // a group of one is just a must-have
    }
    const notTags = take('notTags', array('notTags'));

    // v1 kept one author as text; only "source/handle" is something cardex can still be asked for
    const old = String(r.author ?? '').trim();
    const oldId = old && cardexOriginOf(old);
    if (old && !oldId) dropped.add('author');
    const isId = (id) => typeof id === 'string' && /^[^/]+\/./.test(id);
    const listed = array('authors');
    if (!listed.every(isId)) dropped.add('authors');
    let authors = [...new Set([...(oldId ? [oldId] : []), ...listed.filter(isId)])];
    if (authors.length > MAX_AUTHORS) {
        dropped.add('authors');
        authors = authors.slice(0, MAX_AUTHORS);
    }
    const authorMode = oneOf('authorMode', ['any', 'exclude']);

    const source = sourceList('source');
    const notSource = sourceList('notSource');
    const nsfw = oneOf('nsfw', CARDEX_NSFW.map(n => n.value));
    const kind = oneOf('kind', CARDEX_KINDS.map(k => k.value));
    let minTokens = tokens('minTokens');
    let maxTokens = tokens('maxTokens');
    // a minimum above the maximum is sent as the range between them, so it is kept that way
    // (cardex's own 300 is not a minimum the user set: under a lower maximum cardex drops it)
    if (minTokens !== CARDEX_DEFAULT_STATE.minTokens && maxTokens != null && minTokens > maxTokens) {
        [minTokens, maxTokens] = [maxTokens, minTokens];
    }

    // custom dates are kept as typed (a date box reports partial years); cardexParams checks them
    const date = (key) => {
        const d = r[key] ?? {};
        if (given(d.preset) && !PRESETS.includes(d.preset)) dropped.add(key);
        const preset = PRESETS.includes(d.preset) ? d.preset : 'any';
        const custom = preset === 'custom';
        return { preset, from: custom ? String(d.from ?? '') : '', to: custom ? String(d.to ?? '') : '' };
    };
    const added = date('added');
    const created = date('created');

    const flags = Object.fromEntries(FLAGS.map(k => [k, r[k] === true]));
    const values = {
        q, mode, fields, sort, tags, anyTags, notTags, authors, authorMode, source, notSource, nsfw, kind,
        minTokens, maxTokens, added, created, hasCover: r.hasCover !== false, ...flags,
    };
    // in the default state's key order, so two equal states serialise alike
    const state = Object.fromEntries(Object.keys(CARDEX_DEFAULT_STATE).map(k => [k, values[k]]));
    return { state, dropped: [...dropped] };
}

// a real calendar date with a four-digit year ('0002-01-15' is a year still being typed)
function realDate(text) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(text)) return false;
    const d = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** The dates one Added / Created choice stands for, each only when usable. */
function dateBounds({ preset, from, to }, today) {
    if (preset === 'custom') return { after: realDate(from) ? from : null, before: realDate(to) ? to : null };
    const days = PRESET_DAYS[preset];
    return { after: days ? new Date(today.getTime() - days * 86400000).toISOString().slice(0, 10) : null, before: null };
}

const chubOnly = (s) => s.source.length === 1 && s.source[0] === 'chub';

// commas and backslashes inside an author id are escaped, as the site does for its author lists
const authorList = (ids) => ids.map(id => id.replace(/[\\,]/g, c => `\\${c}`)).join(',');

/** The search as cardex's query string: keys sorted, only what differs from cardex's own defaults. */
export function cardexParams(state, page, today = new Date()) {
    const s = normalizeCardexState(state).state;
    const semantic = isSemantic(s);
    const p = {};
    if (s.q) p.q = s.q;
    if (semantic) p.mode = 'semantic';
    else {
        if (s.fields.length && s.fields.length < CARDEX_DEFAULT_STATE.fields.length) p.fields = s.fields.join(',');
        // relevance only means something with words to rank by
        p.sort = s.sort === 'relevance' && !s.q ? 'newest' : s.sort;
    }
    if (s.tags.length) p.tags = [...s.tags].sort().join(',');
    if (s.anyTags.length) p.any_tags = s.anyTags.map(g => g.join('|')).join(',');
    if (s.notTags.length) p.not_tags = s.notTags.join(',');
    if (s.authors.length) {
        if (s.authorMode === 'exclude') p.not_author = authorList(s.authors);
        else if (s.authors.length === 1) p.author = s.authors[0];
        else p.any_author = authorList(s.authors);
    }
    if (s.source.length && s.source.length < CARDEX_SOURCES.length) p.source = s.source.join(',');
    if (s.notSource.length) p.not_source = s.notSource.join(',');
    if (chubOnly(s) && s.chubVerified) p.chub_verified = 'true';
    if (chubOnly(s) && s.chubRecommended) p.chub_recommended = 'true';
    if (s.nsfw !== 'include') p.nsfw = s.nsfw;
    if (s.kind !== 'both') p.kind = s.kind;
    // normalize keeps min <= max
    const [min, max] = [s.minTokens === CARDEX_DEFAULT_STATE.minTokens ? null : s.minTokens, s.maxTokens];
    if (min != null) p.min_tokens = String(min);
    if (max != null) p.max_tokens = String(max);
    for (const key of ['added', 'created']) {
        const { after, before } = dateBounds(s[key], today);
        if (after) p[`${key}_after`] = after;
        if (before) p[`${key}_before`] = before;
    }
    if (s.excludeForks) p.exclude_forks = 'true';
    // cardex filters lorebooks by cover not at all (the same count with true, false or neither)
    if (!s.hasCover && s.kind !== 'lorebook') p.has_cover = 'false';
    if (s.deletedAll) p.deleted_from_source = 'true';
    if (s.deletedSome) p.deleted_from_any_source = 'true';
    if (page > 1) p.page = String(Math.min(page, semantic ? MAX_SEMANTIC_PAGE : MAX_PAGE));
    // an author id is "source/handle": its slash stays readable (a query string allows it)
    const write = (k) => k.endsWith('author') ? encodeValue(p[k]).replace(/%2F/gi, '/') : encodeValue(p[k]);
    return Object.keys(p).sort().map(k => `${encodeURIComponent(k)}=${write(k)}`).join('&');
}

function dateText(verb, { preset, from, to }) {
    if (preset !== 'custom') return PRESET_DAYS[preset] ? `${verb} past ${preset}` : null;
    const [a, b] = [realDate(from) ? from : null, realDate(to) ? to : null];
    if (a && b) return `${verb} ${a} – ${b}`;
    if (a) return `${verb} from ${a}`;
    return b ? `${verb} until ${b}` : null;
}

/**
 * A tag's name when no lookup has given cardex's own: the slug less a leading U+FE0F and "-"
 * (cardex's slug for "elf" is "\uFE0F-elf", which would read as an exclusion).
 */
export function cardexTagName(slug) {
    const s = String(slug ?? '');
    return s.replace(/^\uFE0F*-?/, '') || s;
}

/**
 * What makes two slugs the same cardex tag: cardex takes "elf" and its own "\uFE0F-elf" for one tag
 * (the same cards), so a leading U+FE0F and "-" and the case do not count.
 */
export function cardexTagKey(slug) {
    return cardexTagName(slug).toLowerCase();
}

/** The slug `state` already holds for the same cardex tag as `slug`; `slug` itself when none. */
export function cardexChosenSlug(state, slug) {
    if (typeof slug !== 'string') return slug;
    const chosen = [...(state[TAG_KEYS.inc] || []), ...(state[TAG_KEYS.exc] || []), ...(state[TAG_KEYS.groups] || []).flat()];
    if (chosen.includes(slug)) return slug;
    const key = cardexTagKey(slug);
    return chosen.find(t => cardexTagKey(t) === key) ?? slug;
}

/**
 * One chip per difference from the defaults, plus cardex's own filters where it applies them.
 * @param {object} state
 * @param {{tagLabel?: (slug: string) => string|undefined}} [names] cardex's names for tags
 * @returns {Chip[]}
 */
export function cardexChips(state, { tagLabel } = {}) {
    const s = normalizeCardexState(state).state;
    const tag = (slug) => tagLabel?.(slug) || cardexTagName(slug);
    const semantic = isSemantic(s);
    const chips = [];
    const add = (id, label, patch, tone = 'neutral') => chips.push({ id, label, tone, patch });
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    const off = (key, label) => { if (s[key]) add(key, label, { [key]: false }); };
    const count = (n) => n.toLocaleString('en-US');

    if (s.q) add('q', `“${s.q}”${semantic ? ' (semantic)' : ''}`, { q: '' });
    // semantic search ignores both "search in" and the sort
    if (!semantic && s.fields.length && s.fields.length < CARDEX_DEFAULT_STATE.fields.length) {
        add('fields', `Search in: ${s.fields.map(f => FIELD_LABELS[f]).join(', ')}`, { fields: [...CARDEX_DEFAULT_STATE.fields] });
    }
    for (const t of s.tags) add(`tag:${t}`, `+ ${tag(t)}`, without('tags', t), 'include');
    s.anyTags.forEach((g, i) => add(`group:${i}`, `Any of ${g.map(tag).join(' or ')}`, { anyTags: s.anyTags.filter((_, n) => n !== i) }, 'include'));
    for (const t of s.notTags) add(`notTag:${t}`, `− ${tag(t)}`, without('notTags', t), 'exclude');
    const exclude = s.authorMode === 'exclude';
    for (const id of s.authors) {
        add(`author:${id}`, `${exclude ? 'Not by' : 'By'} ${id.slice(id.indexOf('/') + 1)}`, without('authors', id), exclude ? 'exclude' : 'include');
    }
    for (const v of s.source) add(`source:${v}`, labelOf(CARDEX_SOURCES, v), without('source', v), 'include');
    for (const v of s.notSource) add(`notSource:${v}`, `− ${labelOf(CARDEX_SOURCES, v)}`, without('notSource', v), 'exclude');
    if (chubOnly(s)) {
        off('chubVerified', 'Chub verified');
        off('chubRecommended', 'Chub recommended');
    }
    if (s.kind !== 'both') add('kind', labelOf(CARDEX_KINDS, s.kind), { kind: 'both' });
    if (s.nsfw !== 'include') add('nsfw', labelOf(CARDEX_NSFW, s.nsfw), { nsfw: 'include' });
    const floor = CARDEX_DEFAULT_STATE.minTokens;
    // cardex's two defaults don't apply to lorebooks, nor the token floor under a lower maximum
    const characters = s.kind !== 'lorebook';
    if (s.minTokens === floor) {
        if (characters && (s.maxTokens == null || s.maxTokens >= floor)) add('minTokens', `Under ${floor} tokens hidden (default)`, { minTokens: 0 }, 'default');
    } else {
        add('minTokens', s.minTokens ? `≥ ${count(s.minTokens)} tokens` : `Under ${floor} tokens shown`, { minTokens: floor });
    }
    if (s.maxTokens != null) add('maxTokens', `≤ ${count(s.maxTokens)} tokens`, { maxTokens: null });
    for (const [key, verb] of [['added', 'Added'], ['created', 'Created']]) {
        const label = dateText(verb, s[key]);
        if (label) add(key, label, { [key]: { ...CARDEX_DEFAULT_STATE[key] } });
    }
    if (characters && !s.hasCover) add('hasCover', 'Cards without a cover shown', { hasCover: true });
    else if (characters) add('hasCover', 'No cover hidden (default)', { hasCover: false }, 'default');
    off('excludeForks', 'No forks');
    off('deletedAll', 'Deleted from all sources');
    off('deletedSome', 'Deleted from a source');
    // relevance without words is sent as newest (cardexParams), so it is not a filter in force
    const sent = s.sort === 'relevance' && !s.q ? 'newest' : s.sort;
    if (!semantic && sent !== 'newest') add('sort', labelOf(CARDEX_SORTS, s.sort), { sort: 'newest' });
    off('hideOwned', 'Hide owned');
    off('hidePossible', 'Hide possible matches');
    return chips;
}

/** How many filters are set, cardex's own defaults not counted. */
export function countCardexFilters(state) {
    return realChipCount(cardexChips(state));
}

const getPath = (state, path) => path.reduce((at, part) => at?.[part], state);

/** A copy of `state` with the value at `path` replaced. */
function setPath(state, [head, ...rest], value) {
    return { ...state, [head]: rest.length ? setPath(state[head] ?? {}, rest, value) : value };
}

const toggled = (list, value) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];

function tagAction(state, given) {
    // the same cardex tag under another slug means the chosen one, whose slug stays
    const tag = cardexChosenSlug(state, given.tag);
    const target = given.target && 'tag' in given.target ? { tag: cardexChosenSlug(state, given.target.tag) } : given.target;
    const { op } = given;
    // already where plus or minus would put it (typed "elf", then the row's + on "\uFE0F-elf"): nothing to add
    if (tag !== given.tag && (op === 'plus' || op === 'minus') && tagPlace(state, TAG_KEYS, tag) === (op === 'plus' ? 'inc' : 'exc')) {
        return state;
    }
    const action = { ...given, tag, ...(target && { target }) };
    if (op === 'or' && tagPlace(state, TAG_KEYS, tag) !== 'or') {
        return setPath(state, ['_ui', 'orOpen'], state._ui?.orOpen === tag ? null : tag);
    }
    const next = applyTagOp(state, TAG_KEYS, action, { max: MAX_TAGS }).state;
    return state._ui?.orOpen ? setPath(next, ['_ui', 'orOpen'], null) : next;
}

/**
 * The sheet's actions, less the screen-only ones its own reduceUi takes. Typed text is stored as typed.
 * @returns {object} a new state, or `state` itself when nothing changes
 */
export function reduceCardex(state, action) {
    const { type, op, key, value } = action;
    switch (type) {
        case 'set':
            return setPath(state, key.split('.'), value);
        case 'toggle': {
            const path = key.split('.');
            const current = getPath(state, path);
            return setPath(state, path, value !== undefined && Array.isArray(current) ? toggled(current, value) : !current);
        }
        case 'tag':
            return tagAction(state, action);
        case 'author': {
            if (op === 'mode') return { ...state, authorMode: value };
            if (op !== 'toggle') return state;
            const authors = state.authors || [];
            if (!authors.includes(action.id) && authors.length >= MAX_AUTHORS) return state;
            return { ...state, authors: toggled(authors, action.id) };
        }
        case 'source': {
            if (op !== 'toggle') return state;
            const [mine, other] = state._ui?.mode?.source === 'out' ? ['notSource', 'source'] : ['source', 'notSource'];
            return {
                ...state,
                [mine]: toggled(state[mine] || [], value),
                [other]: (state[other] || []).filter(v => v !== value),
            };
        }
        case 'date': {
            const next = { ...state[key], [action.part]: value };
            if (action.part === 'preset' && value !== 'custom') Object.assign(next, { from: '', to: '' });
            return { ...state, [key]: next };
        }
        case 'enter': {
            if (key !== 'tags') return state;
            let next = state;
            let typed = false;
            for (const part of String(value ?? '').split(',').map(p => p.trim())) {
                const minus = part.startsWith('-');
                const [tag] = tagSlugs(minus ? part.slice(1) : part);
                if (!tag) continue;
                typed = true;
                // Enter only adds; plus and minus on a tag already there would take it off
                if (tagPlace(next, TAG_KEYS, tag) === (minus ? 'exc' : 'inc')) continue;
                next = tagAction(next, { type: 'tag', op: minus ? 'minus' : 'plus', tag });
            }
            return typed ? setPath(next, ['_ui', 'text', 'tags'], '') : state;
        }
        default:
            return state;
    }
}
