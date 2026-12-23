// Saucepan's search and filter state: normalising and migration, request body, chips and sheet actions.
// Pure (node-testable).

import { SAUCEPAN_CW_TAGS } from './saucepan-tag-list.js';
import { applyTagOp, tagPlace } from '../filter-sheet/tag-groups.js';

/** @typedef {import('../filter-sheet/sheet-model.js').Chip} Chip */

const sort = (value, label, orderBy, asc) => ({ value, label, orderBy, asc });

export const SAUCEPAN_SORT_OPTIONS = [
    sort('trending', 'Trending', 'trending', false),
    sort('popular', 'Most popular', 'popularity', false),
    sort('unpopular', 'Least popular', 'popularity', true),
    sort('new', 'New', 'created', false),
    sort('new_unfiltered', 'New (Unfiltered)', 'created_unfiltered', false),
    sort('oldest', 'Oldest first', 'created', true),
    sort('updated', 'Recently updated', 'updated', false),
    sort('least_updated', 'Least recently updated', 'updated', true),
    sort('name_asc', 'Name A–Z', 'name', true),
    sort('name_desc', 'Name Z–A', 'name', false),
    sort('portraits', 'Most portraits', 'portrait_count', false),
    sort('lorebooks', 'Most lorebooks', 'lorebook_count', false),
    sort('collections', 'Most collections', 'group_count', false),
    sort('scenarios', 'Most scenarios', 'scenario_count', false),
    sort('random', 'Random', 'random', false),
];
export const SAUCEPAN_SORTS = SAUCEPAN_SORT_OPTIONS.map(o => o.value);

/** Sort values of earlier versions, still found in saved searches and in Settings > Online. */
export const SAUCEPAN_LEGACY_SORTS = Object.freeze({
    saucepan_new: 'new', saucepan_trending: 'trending', saucepan_popular: 'popular',
});

export const SAUCEPAN_DEFAULT_STATE = Object.freeze({
    sort: 'new_unfiltered',
    query: '',
    tags: Object.freeze([]),
    anyTags: Object.freeze([]),
    excludedTags: Object.freeze([]),
    fandoms: Object.freeze([]),
    excludedFandoms: Object.freeze([]),
    matchAllFandoms: false,
    posted: Object.freeze({ preset: 'any', from: '', to: '' }),
    nsfw: false,
    contentWarnings: true,
    extraSpicy: 'any',
    must: Object.freeze({ portraits: false, collections: false, lorebooks: false, playbooks: false, music: false, scenarios: false }),
    openDefinition: true,
    groupChats: 'any',
    creators: 'all',
    hideOwned: false,
    hidePossible: false,
    customProvidersOnly: false,
});

/** The Character Library toggles, Open definition and Spicy: these persist on their own between visits. */
export const SAUCEPAN_FEATURE_KEYS = ['hideOwned', 'hidePossible', 'openDefinition', 'customProvidersOnly', 'nsfw'];

const TAG_KEYS = { inc: 'tags', exc: 'excludedTags', groups: 'anyTags' };
const MAX_TAGS = 20;
const FLAGS = ['matchAllFandoms', 'nsfw', 'contentWarnings', 'openDefinition', 'hideOwned', 'hidePossible', 'customProvidersOnly'];
const CHOICES = {
    extraSpicy: ['any', 'hide', 'only'],
    groupChats: ['any', 'any_pairing', 'same_creator', 'same_collection'],
    creators: ['all', 'following', 'not_following'],
};
const PRESET_DAYS = { day: 1, week: 7, '2w': 14, month: 30, '3m': 90, '6m': 180, year: 365 };
const PRESET_LABELS = { day: 'day', week: 'week', '2w': '2 weeks', month: 'month', '3m': '3 months', '6m': '6 months', year: 'year' };
const PRESETS = ['any', ...Object.keys(PRESET_DAYS), 'custom'];
// Each must-have: its chip label and the field it adds to the search.
const MUST = {
    portraits: { label: 'Has multiple portraits', body: { min_portrait_count: 1 } },
    collections: { label: 'In collections', body: { min_group_count: 1 } },
    lorebooks: { label: 'Has lorebooks', body: { min_lorebook_count: 1 } },
    playbooks: { label: 'Has playbooks', body: { has_playbook: true } },
    music: { label: 'Has music', body: { has_music: true } },
    scenarios: { label: 'Has scenarios', body: { min_scenario_count: 2 } },
};

const uniqueStrings = (v) => [...new Set((Array.isArray(v) ? v : []).map(x => String(x ?? '').trim()).filter(Boolean))];

/**
 * A stored, typed or old-version search made safe: every key of the default state, no others (`_ui` goes too).
 * @returns {{ state: object, dropped: string[] }} dropped = keys holding values that could not be used
 */
export function normalizeSaucepanState(raw) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
    const dropped = [];
    const given = (v) => v !== undefined && v !== null && v !== '';
    // Old keys win over new ones: nothing writes them now, and a stored old Feature is merged over a current state.
    if (r.hideExtreme !== undefined) r.contentWarnings = !r.hideExtreme;
    if (r.showLocked !== undefined) r.openDefinition = !r.showLocked;

    // in the default state's key order, so two equal states serialise alike
    const state = { ...SAUCEPAN_DEFAULT_STATE };
    if (given(r.sort)) {
        const value = SAUCEPAN_LEGACY_SORTS[r.sort] ?? r.sort;
        if (SAUCEPAN_SORTS.includes(value)) state.sort = value;
        else dropped.push('sort');
    }
    state.query = String(r.query ?? '').trim();

    // a tag keeps its first place only: must-have, then the groups, then excluded
    const seen = new Set();
    const take = (list) => uniqueStrings(list).filter(t => !seen.has(t) && seen.add(t));
    state.tags = take(r.tags);
    state.anyTags = [];
    for (const members of Array.isArray(r.anyTags) ? r.anyTags : []) {
        const group = take(members);
        if (group.length > 1) state.anyTags.push(group);
        else state.tags.push(...group); // a group of one is just a must-have
    }
    state.excludedTags = take(r.excludedTags);
    state.fandoms = uniqueStrings(r.fandoms);
    state.excludedFandoms = uniqueStrings(r.excludedFandoms).filter(f => !state.fandoms.includes(f));

    for (const key of FLAGS) if (given(r[key])) state[key] = !!r[key];
    for (const [key, values] of Object.entries(CHOICES)) {
        if (!given(r[key])) continue;
        if (values.includes(r[key])) state[key] = r[key];
        else dropped.push(key);
    }

    // custom dates are kept as typed (a date box reports partial years); saucepanSearchBody checks them
    const posted = r.posted ?? {};
    if (given(posted.preset) && !PRESETS.includes(posted.preset)) dropped.push('posted');
    const preset = PRESETS.includes(posted.preset) ? posted.preset : 'any';
    const custom = preset === 'custom';
    state.posted = { preset, from: custom ? String(posted.from ?? '') : '', to: custom ? String(posted.to ?? '') : '' };
    state.must = Object.fromEntries(Object.keys(MUST).map(k => [k, !!r.must?.[k]]));

    // report in the default state's key order
    const order = Object.keys(SAUCEPAN_DEFAULT_STATE);
    dropped.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { state, dropped };
}

// a real calendar date with a four-digit year ('0002-01-15' is a year still being typed)
function realDate(text) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(text)) return false;
    const d = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

/** The dates the Posted choice stands for, each null unless usable. */
function postedBounds({ preset, from, to }, today) {
    if (preset === 'custom') return { from: realDate(from) ? from : null, to: realDate(to) ? to : null };
    const days = PRESET_DAYS[preset];
    return { from: days ? new Date(today.getTime() - days * 86400000).toISOString().slice(0, 10) : null, to: null };
}

/**
 * The search as the body of POST /api/v1/search.
 * @param {object} state
 * @param {{limit: number, offset: number, persistentExclude?: string[], cwTags?: readonly string[], today?: Date}} opts
 *   persistentExclude: the tags excluded in Settings; cwTags: excluded when content warnings are off
 */
export function saucepanSearchBody(state, { limit, offset, persistentExclude = [], cwTags = SAUCEPAN_CW_TAGS, today = new Date() }) {
    const s = normalizeSaucepanState(state).state;
    const { orderBy, asc } = SAUCEPAN_SORT_OPTIONS.find(o => o.value === s.sort);
    const cnf = [...s.tags.map(t => [t]), ...s.anyTags];
    const posted = postedBounds(s.posted, today);
    return {
        text_search: s.query || null,
        ...(cnf.length ? { cnf_tags: cnf } : {}),
        excluded_tags: [...new Set([...s.excludedTags, ...persistentExclude, ...(s.contentWarnings ? [] : cwTags)])],
        fandom_tags: s.fandoms,
        excluded_fandom_tags: s.excludedFandoms,
        match_all_fandom_tags: s.matchAllFandoms,
        limit,
        offset,
        sus: s.nsfw,
        extra_spicy: s.extraSpicy === 'any' ? null : s.extraSpicy === 'only',
        order_by: orderBy,
        asc,
        ...Object.assign({}, ...Object.keys(MUST).filter(k => s.must[k]).map(k => MUST[k].body)),
        ...(s.groupChats !== 'any' ? { group_chat_filter: s.groupChats } : {}),
        ...(s.creators !== 'all' ? { creator_follow_filter: s.creators } : {}),
        posted_at_from: posted.from,
        posted_at_to: posted.to,
        open_definition_only: s.openDefinition,
        hide_hidden_content: false,
    };
}

function postedText({ preset, from, to }) {
    if (preset !== 'custom') return PRESET_LABELS[preset] ? `Posted past ${PRESET_LABELS[preset]}` : null;
    const [a, b] = [realDate(from) ? from : null, realDate(to) ? to : null];
    if (a && b) return `Posted ${a} – ${b}`;
    if (a) return `Posted from ${a}`;
    return b ? `Posted until ${b}` : null;
}

/**
 * One chip per difference from the defaults. A patch holds whole values: it is not deep-merged.
 * @param {object} state
 * @param {{tagLabel?: (slug: string) => string|undefined, fandomLabel?: (id: string) => string|undefined}} [names]
 *   the site's names for tags and fandoms; without one (or for a value it doesn't know) the slug or id shows
 * @returns {Chip[]}
 */
export function saucepanChips(state, { tagLabel, fandomLabel } = {}) {
    const s = normalizeSaucepanState(state).state;
    const tag = (slug) => tagLabel?.(slug) || slug;
    const fandom = (id) => fandomLabel?.(id) || id;
    const chips = [];
    const add = (id, label, patch, tone = 'neutral') => chips.push({ id, label, tone, patch });
    const without = (key, value) => ({ [key]: s[key].filter(v => v !== value) });
    const flag = (key, label, tone) => {
        if (s[key] !== SAUCEPAN_DEFAULT_STATE[key]) add(key, label, { [key]: SAUCEPAN_DEFAULT_STATE[key] }, tone);
    };

    if (s.query) add('query', `“${s.query}”`, { query: '' });
    for (const t of s.tags) add(`tag:${t}`, `+ ${tag(t)}`, without('tags', t), 'include');
    s.anyTags.forEach((g, i) => add(`group:${i}`, `Any of ${g.map(tag).join(' or ')}`, { anyTags: s.anyTags.filter((_, n) => n !== i) }, 'include'));
    for (const t of s.excludedTags) add(`excludedTag:${t}`, `− ${tag(t)}`, without('excludedTags', t), 'exclude');
    for (const f of s.fandoms) add(`fandom:${f}`, `+ ${fandom(f)}`, without('fandoms', f), 'include');
    for (const f of s.excludedFandoms) add(`excludedFandom:${f}`, `− ${fandom(f)}`, without('excludedFandoms', f), 'exclude');
    flag('matchAllFandoms', 'Match all fandoms');
    const posted = postedText(s.posted);
    if (posted) add('posted', posted, { posted: { ...SAUCEPAN_DEFAULT_STATE.posted } });
    flag('nsfw', 'Spicy');
    if (s.extraSpicy !== 'any') add('extraSpicy', s.extraSpicy === 'only' ? 'Extra spicy only' : 'Extra spicy hidden', { extraSpicy: 'any' });
    flag('contentWarnings', 'No content warnings', 'exclude');
    for (const [k, { label }] of Object.entries(MUST)) {
        if (s.must[k]) add(`must:${k}`, label, { must: { ...s.must, [k]: false } });
    }
    if (s.groupChats !== 'any') add('groupChats', `Group chats: ${s.groupChats.replace('_', ' ')}`, { groupChats: 'any' });
    if (s.creators !== 'all') add('creators', `Creators: ${s.creators === 'following' ? 'followed' : 'not followed'}`, { creators: 'all' });
    if (s.sort !== SAUCEPAN_DEFAULT_STATE.sort) {
        add('sort', SAUCEPAN_SORT_OPTIONS.find(o => o.value === s.sort).label, { sort: SAUCEPAN_DEFAULT_STATE.sort });
    }
    flag('hideOwned', 'Hide owned');
    flag('hidePossible', 'Hide possible');
    flag('customProvidersOnly', 'Custom providers allowed');
    flag('openDefinition', 'Locked too');
    return chips;
}

const getPath = (state, path) => path.reduce((at, part) => at?.[part], state);

/** A copy of `state` with the value at `path` replaced. */
function setPath(state, [head, ...rest], value) {
    return { ...state, [head]: rest.length ? setPath(state[head] ?? {}, rest, value) : value };
}

/** A fandom goes include → exclude → off; `remove` takes it off from either list. */
function fandomAction(state, value, remove) {
    const inc = state.fandoms || [];
    const exc = state.excludedFandoms || [];
    if (value === undefined || (remove && !inc.includes(value) && !exc.includes(value))) return state;
    const drop = (list) => list.filter(v => v !== value);
    if (!remove && inc.includes(value)) return { ...state, fandoms: drop(inc), excludedFandoms: [...drop(exc), value] };
    if (!remove && !exc.includes(value)) return { ...state, fandoms: [...inc, value] };
    return { ...state, fandoms: drop(inc), excludedFandoms: drop(exc) };
}

function tagAction(state, action) {
    const { op, tag } = action;
    if (op === 'or' && tagPlace(state, TAG_KEYS, tag) !== 'or') {
        return setPath(state, ['_ui', 'orOpen'], state._ui?.orOpen === tag ? null : tag);
    }
    const next = applyTagOp(state, TAG_KEYS, action, { max: MAX_TAGS }).state;
    return state._ui?.orOpen ? setPath(next, ['_ui', 'orOpen'], null) : next;
}

// Saucepan's tags are lower case with underscores; "," and "|" are never part of one
const tagSlug = (text) => String(text).replace(/[,|]/g, '').trim().toLowerCase().replace(/\s+/g, '_');

/**
 * The sheet's actions, less the screen-only ones its own reduceUi takes. Typed text is stored as typed.
 * @returns {object} a new state, or `state` itself when nothing changes
 */
export function reduceSaucepan(state, action) {
    const { type, key, value } = action;
    switch (type) {
        case 'set':
            return setPath(state, key.split('.'), value);
        case 'toggle': {
            if (key === 'fandoms' || key === 'fandoms:remove') return fandomAction(state, value, key !== 'fandoms');
            const path = key.split('.');
            return setPath(state, path, !getPath(state, path));
        }
        case 'tag':
            return tagAction(state, action);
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
                const tag = tagSlug(minus ? part.slice(1) : part);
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
