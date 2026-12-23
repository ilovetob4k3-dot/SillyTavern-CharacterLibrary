// cardex's filter sheet: its sections (the approved cardex screen, in order), the tag and author
// lookups, and the live count. The state logic is cardex-filters.js; the browse view does the wiring.

import {
    CARDEX_SORTS, CARDEX_SOURCES, CARDEX_KINDS, CARDEX_NSFW, cardexTagSlug,
    fetchCardexTags, fetchCardexAuthors, fetchCardexCount,
} from './cardex-api.js';
import { normalizeCardexState, cardexChips, cardexTagName, reduceCardex } from './cardex-filters.js';
import { tagPlace, orTargets } from '../filter-sheet/tag-groups.js';

/** Debounce for typing into a lookup box, and for the footer's count. Tests set these to 0. */
export const cardexSheetTiming = { lookupMs: 250, countMs: 250 };

const TAG_KEYS = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const COUNT_CACHE = 50;

const FIELDS = [
    { value: 'name', label: 'Name' },
    { value: 'description', label: 'Tagline and description' },
    { value: 'character', label: 'Character definition' },
    { value: 'lorebook', label: 'Lorebook, creator and tags' },
];
const DATE_PRESETS = [
    { value: 'any', label: 'Any date' },
    { value: 'day', label: 'Past day' },
    { value: 'week', label: 'Past week' },
    { value: 'month', label: 'Past month' },
    { value: 'year', label: 'Past year' },
    { value: 'custom', label: 'Custom range…' },
];
const number = (n) => Number(n).toLocaleString('en-US');
const siteLabel = (source) => CARDEX_SOURCES.find(s => s.value === source)?.label || source || '';
const hasWords = (s) => !!String(s.q ?? '').trim();
// semantic search ranks by meaning and ignores sort and "search in"; without words it runs as text
const semanticWithWords = (s) => s.mode === 'semantic' && hasWords(s);
const chubOnly = (s) => (s.source || []).length === 1 && s.source[0] === 'chub';
const normalize = (s) => normalizeCardexState(s).state;
const stateKey = (s) => JSON.stringify(normalize(s));

/** @param {object} state the sheet's working state (no `_ui`) */
function sections(state) {
    const semantic = semanticWithWords(state || {});
    return [
        { type: 'search', key: 'q', placeholder: 'Search cards…' },
        {
            type: 'segmented', key: 'mode',
            options: [{ value: 'fts', label: 'Text' }, { value: 'semantic', label: 'Semantic' }],
            help: (st) => st.mode === 'semantic' ? 'Semantic finds cards by meaning, not exact words.' : 'Text matches the words you type.',
        },
        {
            type: 'group', title: 'Search in', note: semantic ? 'Text only' : undefined,
            sections: [{ type: 'checkChips', key: 'fields', options: FIELDS, disabled: semanticWithWords }],
        },
        {
            type: 'select', key: 'sort', label: 'Sort by', options: CARDEX_SORTS,
            shown: (st) => semanticWithWords(st) ? 'relevance' : st.sort,
            disabled: semanticWithWords,
            help: (st) => semanticWithWords(st) ? 'Semantic search always ranks by meaning, and shows up to 240 cards.'
                : st.sort === 'relevance' && !hasWords(st) ? 'Relevance needs words to rank by; until then the newest come first.' : null,
        },
        { type: 'tagPicker', ...TAG_KEYS },
        { type: 'authorPicker', key: 'authors', modeKey: 'authorMode' },
        {
            type: 'group', title: 'Filters',
            sections: [
                {
                    type: 'includeExclude', key: 'source', notKey: 'notSource', options: CARDEX_SOURCES, collapsible: true,
                    extra: [
                        { key: 'chubVerified', label: 'Chub verified', enabled: chubOnly },
                        { key: 'chubRecommended', label: 'Chub recommended', enabled: chubOnly },
                    ],
                },
                { type: 'select', key: 'kind', label: 'Kind', options: CARDEX_KINDS },
                { type: 'select', key: 'nsfw', label: 'NSFW', options: CARDEX_NSFW },
                // an emptied Min box is null, which cardex-filters reads as cardex's own 300
                {
                    type: 'numbers', items: [
                        { key: 'minTokens', label: 'Min tokens', placeholder: '300' },
                        { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
                    ],
                },
                { type: 'dateRange', key: 'added', label: 'Added', presets: DATE_PRESETS },
                { type: 'dateRange', key: 'created', label: 'Created', presets: DATE_PRESETS },
            ],
        },
        {
            type: 'group', title: 'Cards',
            sections: [{
                type: 'switches', items: [
                    { key: 'excludeForks', label: 'Hide forks', hint: 'Copies of a card already listed' },
                    { key: 'hasCover', label: 'Only cards with a cover', hint: 'On by default on cardex' },
                    { key: 'deletedAll', label: 'Deleted from all sources', hint: 'Only cards gone everywhere' },
                    { key: 'deletedSome', label: 'Deleted from a source', hint: 'Gone from at least one site' },
                ],
            }],
        },
        {
            type: 'group', title: 'Character Library', note: 'stay as you leave them',
            sections: [{
                type: 'switches', items: [
                    { key: 'hideOwned', label: 'Hide owned', hint: 'Already in your library' },
                    { key: 'hidePossible', label: 'Hide possible matches', hint: 'Probably in your library' },
                    { key: 'restoreLast', label: 'Come back to my last search', hint: 'cardex opens on the search you left' },
                ],
            }],
        },
        { type: 'saved' },
    ];
}

// ── Lookups and the count, one store per view ──

const stores = new WeakMap();

function storeOf(view) {
    let L = stores.get(view);
    if (!L) {
        const kind = () => ({ q: '', rows: [], next: null, token: 0, timer: null, requested: false });
        L = {
            tags: kind(),
            authors: kind(),
            names: new Map(), // author id -> { name, site }, for chips whose author is not among the rows
            tagNames: new Map(), // tag slug -> cardex's label ("\uFE0F-elf" -> "elf"), for chips and or-with targets
            counts: new Map(), // normalised state -> count text
            count: { token: 0, timer: null, cancel: null },
        };
        stores.set(view, L);
    }
    return L;
}

/**
 * Author names seen in results, so a chosen author's chip shows its name.
 * @returns {boolean} whether a name was learnt for one of `chosen`
 */
export function rememberAuthorNames(view, rows, chosen = []) {
    const { names } = storeOf(view);
    let learnt = false;
    for (const r of rows || []) {
        if (!r?.authorSource || !r.authorHandle || !r.author) continue;
        const id = `${r.authorSource}/${r.authorHandle}`;
        if (chosen.includes(id) && names.get(id)?.name !== r.author) learnt = true;
        names.set(id, { name: r.author, site: siteLabel(r.authorSource) });
    }
    return learnt;
}

/** A tag's name: cardex's label once a lookup has listed it, else the slug made readable. */
function tagLabel(view, slug) {
    return storeOf(view).tagNames.get(slug) || cardexTagName(slug);
}

/** cardex's chips, tags and authors named as cardex lists them rather than by slug or handle. */
function chips(view, state) {
    const { names } = storeOf(view);
    return cardexChips(state, { tagLabel: (slug) => tagLabel(view, slug) }).map((c) => {
        const name = c.id.startsWith('author:') && names.get(c.id.slice('author:'.length))?.name;
        return name ? { ...c, label: c.label.replace(/^(Not by|By) .*$/s, (_, lead) => `${lead} ${name}`) } : c;
    });
}

/** On opening the sheet: a lookup left on typed words starts again from the most-used list. */
export function onCardexSheetOpen(view) {
    const L = storeOf(view);
    for (const kind of ['tags', 'authors']) {
        const k = L[kind];
        if (k.q) Object.assign(k, { q: '', rows: [], next: null, requested: false, token: k.token + 1 });
        clearTimeout(k.timer);
    }
}

const lookupText = (kind, text) => {
    const t = String(text ?? '').trim();
    return kind === 'tags' ? t.replace(/^-/, '').trim() : t;
};

async function runLookup(view, kind, q, cursor = null) {
    const k = storeOf(view)[kind];
    const token = ++k.token;
    k.requested = true;
    try {
        const res = kind === 'tags' ? await fetchCardexTags({ q, cursor }) : await fetchCardexAuthors({ q, cursor });
        if (token !== k.token) return;
        const rows = kind === 'tags' ? res.tags : res.authors;
        if (kind === 'authors') {
            const { names } = storeOf(view);
            for (const a of rows) names.set(a.id, { name: a.name, site: siteLabel(a.source) });
        } else {
            const { tagNames } = storeOf(view);
            for (const t of rows) if (t.label) tagNames.set(t.slug, t.label);
        }
        const id = kind === 'tags' ? 'slug' : 'id';
        const seen = new Set(cursor ? k.rows.map(r => r[id]) : []);
        k.rows = cursor ? [...k.rows, ...rows.filter(r => !seen.has(r[id]))] : rows;
        k.q = q;
        k.next = res.next ?? null;
    } catch (err) {
        if (token !== k.token) return;
        console.warn(`[cardexSheet] ${kind} lookup failed:`, err);
        if (!cursor) Object.assign(k, { q, rows: [], next: null });
    }
    view.refreshFilterSheet?.();
}

function scheduleLookup(view, kind, text) {
    const k = storeOf(view)[kind];
    clearTimeout(k.timer);
    const q = lookupText(kind, text);
    k.timer = setTimeout(() => runLookup(view, kind, q), cardexSheetTiming.lookupMs);
}

function lookups(view, state) {
    const L = storeOf(view);
    // the first time the sheet shows them, the most-used tags and authors
    for (const kind of ['tags', 'authors']) {
        if (!L[kind].requested) runLookup(view, kind, lookupText(kind, state._ui?.text?.[kind]));
    }
    const chosen = state.authors || [];
    const authorRows = L.authors.rows.map(a => ({
        id: a.id, name: a.name, site: siteLabel(a.source), count: a.count, on: chosen.includes(a.id),
    }));
    // a chosen author not among the rows still heads the list, so its chip keeps its name
    const missing = chosen.filter(id => !authorRows.some(r => r.id === id)).map(id => {
        const known = L.names.get(id);
        const [source, ...handle] = String(id).split('/');
        return { id, name: known?.name || handle.join('/'), site: known?.site || siteLabel(source), count: null, on: true };
    });
    return {
        tags: L.tags.rows.map(r => ({ ...r, place: tagPlace(state, TAG_KEYS, r.slug) })),
        tagLabel: (slug) => tagLabel(view, slug), // the chosen chips' names
        // the targets as orTargets gives them, named as cardex names them
        tagTargets: (slug) => orTargets(state, TAG_KEYS, slug).map(({ target }) => ({
            target,
            label: 'group' in target
                ? (state.anyTags?.[target.group] || []).map(t => tagLabel(view, t)).join(' or ')
                : tagLabel(view, target.tag),
        })),
        tagsMore: L.tags.next != null ? (L.tags.q ? 'Load more matches' : 'Load more tags') : null,
        authors: [...missing, ...authorRows],
    };
}

/** "1,234", or "100,000+" when cardex stopped counting; '' when it gave no number. */
function countLabel({ total, capped }) {
    if (total == null) return '';
    return `${number(total)}${capped ? '+' : ''}`;
}

/** The count for one search, from the cache or from cardex (cached once it lands). */
export function cardexCountFor(view, state) {
    const L = storeOf(view);
    const key = stateKey(state);
    if (L.counts.has(key)) return Promise.resolve(L.counts.get(key));
    return fetchCardexCount(normalize(state)).then((res) => {
        const text = countLabel(res);
        L.counts.set(key, text);
        if (L.counts.size > COUNT_CACHE) L.counts.delete(L.counts.keys().next().value);
        return text;
    });
}

/** The known count for a search, without asking cardex; undefined when not known. */
export function cardexKnownCount(view, state) {
    return storeOf(view).counts.get(stateKey(state));
}

/**
 * The footer's N. A count already known comes back at once; otherwise a promise that settles once
 * the debounced count lands (the button keeps its last text meanwhile). A call superseded by a newer
 * one settles with whatever is known, and the sheet ignores it.
 */
function countText(view, state) {
    const L = storeOf(view);
    const c = L.count;
    clearTimeout(c.timer);
    c.cancel?.();
    const token = ++c.token;
    const known = L.counts.get(stateKey(state));
    if (known !== undefined) return known;
    return new Promise((resolve, reject) => {
        c.cancel = () => resolve('');
        c.timer = setTimeout(() => {
            cardexCountFor(view, state).then(
                (text) => { if (token === c.token) resolve(text); },
                (err) => { if (token === c.token) reject(err); },
            );
        }, cardexSheetTiming.countMs);
    });
}

const sameWord = (a, b) => !!a && !!b && cardexTagSlug(a) === cardexTagSlug(b);

/**
 * Enter in the tag box: a word that is a listed tag's name adds that tag (cardex's slug for "elf" is
 * "\uFE0F-elf", so the typed word alone would add a second, different tag); a word that reaches a tag
 * through an alias adds that tag.
 */
function aliasEnter(view, action) {
    const typed = String(action.value ?? '').trim();
    if (!typed || typed.includes(',')) return action;
    const minus = typed.startsWith('-');
    const word = (minus ? typed.slice(1) : typed).trim();
    const { q, rows } = storeOf(view).tags;
    const named = rows.find(r => String(r.label ?? '').trim().toLowerCase() === word.toLowerCase());
    if (named) return { ...action, value: `${minus ? '-' : ''}${named.slug}` };
    const first = rows[0];
    if (!first?.matched || !sameWord(q, word) || !sameWord(first.matched, word)) return action;
    return { ...action, value: `${minus ? '-' : ''}${first.slug}` };
}

/**
 * @param {import('../browse-view.js').BrowseView} view
 * @param {{restoreLast?: {set: (on: boolean) => void}}} [opts] the "Come back to my last search" setting
 */
export function cardexSheetSpec(view, { restoreLast } = {}) {
    const reduce = (state, action) => {
        if (action.type === 'enter' && action.key === 'tags') {
            const next = reduceCardex(state, aliasEnter(view, action));
            // the box empties: show the most-used tags again
            if (next !== state && storeOf(view).tags.q) scheduleLookup(view, 'tags', '');
            return next;
        }
        const next = reduceCardex(state, action);
        if (action.type === 'toggle' && action.key === 'restoreLast') restoreLast?.set(!!next.restoreLast);
        return next;
    };
    return {
        title: 'Search & filters',
        searchLabel: 'Search cardex',
        defaultLine: 'Newest added · all cards',
        sections,
        reduce,
        lookups: (state) => lookups(view, state),
        chips: (state) => chips(view, state),
        normalize,
        countText: (state) => countText(view, state),
        onLookup: (key, text) => { if (key === 'tags' || key === 'authors') scheduleLookup(view, key, text); },
        onMore: (key) => {
            const k = storeOf(view).tags;
            if (key === 'tags' && k.next != null) runLookup(view, 'tags', k.q, k.next);
        },
    };
}
