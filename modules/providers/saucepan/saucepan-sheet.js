// Saucepan's filter sheet: its sections (the approved Saucepan screen, in order), the tag rows from
// Saucepan's own list and the fandom rows. The state logic is saucepan-filter-state.js; the browse
// view does the wiring. Saucepan has no count endpoint, so the footer reads "Show results".

import {
    SAUCEPAN_SORT_OPTIONS, normalizeSaucepanState, saucepanChips, reduceSaucepan,
} from './saucepan-filter-state.js';
import { SAUCEPAN_TAG_LIST, SAUCEPAN_CW_TAGS } from './saucepan-tag-list.js';
import { tagPlace, orTargets } from '../filter-sheet/tag-groups.js';

const TAG_KEYS = { inc: 'tags', exc: 'excludedTags', groups: 'anyTags' };
const TAG_PAGE = 8;

const POSTED = [
    { value: 'any', label: 'Any time' },
    { value: 'day', label: 'Past day' },
    { value: 'week', label: 'Past week' },
    { value: '2w', label: 'Past 2 weeks' },
    { value: 'month', label: 'Past month' },
    { value: '3m', label: 'Past 3 months' },
    { value: '6m', label: 'Past 6 months' },
    { value: 'year', label: 'Past year' },
    { value: 'custom', label: 'Custom range…' },
];
const EXTRA_SPICY = [{ value: 'any', label: 'Show' }, { value: 'hide', label: 'Hide' }, { value: 'only', label: 'Only' }];
const GROUP_CHATS = [
    { value: 'any', label: 'Any policy' },
    { value: 'any_pairing', label: 'Any pairing' },
    { value: 'same_creator', label: 'Same creator' },
    { value: 'same_collection', label: 'Same collection' },
];
const CREATORS = [{ value: 'all', label: 'All creators' }, { value: 'following', label: 'Followed' }, { value: 'not_following', label: 'Not followed' }];
const MUST_HAVE = [
    { key: 'must.portraits', label: 'Multi-portrait' },
    { key: 'must.collections', label: 'Collections' },
    { key: 'must.lorebooks', label: 'Lorebooks' },
    { key: 'must.playbooks', label: 'Playbooks' },
    { key: 'must.music', label: 'Music' },
    { key: 'must.scenarios', label: 'Scenarios' },
    { key: 'openDefinition', label: 'Open definition' },
];

const LISTED = new Map(SAUCEPAN_TAG_LIST.map(t => [t.slug, t.label]));

/** The site's name for a tag; a tag it doesn't list reads as its slug with spaces. */
export function saucepanTagLabel(slug) {
    return LISTED.get(slug) || String(slug).replace(/_/g, ' ');
}

function sortHelp(st) {
    if (st.sort === 'new') return 'New filters releases to reduce spam. New (Unfiltered) shows all matches.';
    if (st.sort === 'new_unfiltered') return 'Shows every new companion. New filters releases to reduce spam.';
    return null;
}

/** @param {boolean} signedIn Creators needs a Saucepan session */
function sections(signedIn) {
    return [
        { type: 'search', key: 'query', placeholder: 'Companions by name or author' },
        { type: 'select', key: 'sort', label: 'Sort by', options: SAUCEPAN_SORT_OPTIONS.map(({ value, label }) => ({ value, label })), help: sortHelp },
        { type: 'dateRange', key: 'posted', label: 'Posted', presets: POSTED },
        {
            type: 'group', title: 'Content',
            sections: [
                { type: 'switches', items: [{ key: 'contentWarnings', label: 'Content warnings', hint: `off hides ${SAUCEPAN_CW_TAGS.length} warning tags, as on Saucepan` }, { key: 'nsfw', label: 'Spicy' }] },
                { type: 'select', key: 'extraSpicy', label: 'Extra spicy', options: EXTRA_SPICY },
            ],
        },
        { type: 'group', title: 'Must have', sections: [{ type: 'chipToggles', items: MUST_HAVE }] },
        { type: 'select', key: 'groupChats', label: 'Group chats', options: GROUP_CHATS },
        ...(signedIn ? [{ type: 'select', key: 'creators', label: 'Creators', options: CREATORS }] : []),
        { type: 'tagPicker', ...TAG_KEYS, emptyTitle: 'All tags' },
        {
            type: 'group', title: 'Fandoms',
            sections: [
                { type: 'triList', rowsKey: 'fandoms', placeholder: 'Find a fandom' },
                { type: 'switches', items: [{ key: 'matchAllFandoms', label: 'Match all included', hint: 'Off: any one of them is enough' }] },
            ],
        },
        {
            type: 'group', title: 'Character Library', note: 'stay as you leave them',
            sections: [{
                type: 'switches', items: [
                    { key: 'hideOwned', label: 'Hide owned', hint: 'Already in your library' },
                    { key: 'hidePossible', label: 'Hide possible matches', hint: 'Probably in your library' },
                    { key: 'customProvidersOnly', label: 'Custom providers allowed', hint: 'Ones Character Library can capture' },
                ],
            }],
        },
        { type: 'saved' },
    ];
}

// ── Tag paging, one per view ──

const pages = new WeakMap();

function pageOf(view, q) {
    let p = pages.get(view);
    if (!p || p.q !== q) {
        p = { q, limit: TAG_PAGE };
        pages.set(view, p);
    }
    return p;
}

/** Every tag Saucepan lists, in its order, then the ones seen only in results. */
function allTags(discovered) {
    const extra = [...(discovered?.() || [])].filter(slug => !LISTED.has(slug)).sort((a, b) => a.localeCompare(b));
    return [...SAUCEPAN_TAG_LIST.map(t => ({ slug: t.slug, label: t.label })), ...extra.map(slug => ({ slug, label: saucepanTagLabel(slug) }))];
}

const tagQuery = (text) => String(text ?? '').trim().replace(/^-/, '').trim().toLowerCase();

function matchingTags(discovered, q) {
    const all = allTags(discovered);
    if (!q) return all;
    const asSlug = q.replace(/\s+/g, '_');
    return all.filter(t => t.slug.includes(q) || t.slug.includes(asSlug) || t.label.toLowerCase().includes(q));
}

function lookups(view, ctx, state) {
    const q = tagQuery(state._ui?.text?.tags);
    const matches = matchingTags(ctx.discoveredTags, q);
    const { limit } = pageOf(view, q);

    const list = ctx.fandoms?.();
    if (!list) ctx.loadFandoms?.();
    const fandomName = fandomNamer(ctx);
    const inc = state.fandoms || [];
    const exc = state.excludedFandoms || [];
    const fq = String(state._ui?.text?.fandoms ?? '').trim().toLowerCase();
    const fandomRows = (list || [])
        .filter(f => !fq || [f.name, f.id, f.searchTerms].some(v => String(v || '').toLowerCase().includes(fq)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(f => ({ value: f.id, label: f.name, state: inc.includes(f.id) ? 'inc' : exc.includes(f.id) ? 'exc' : undefined }));

    return {
        tags: matches.slice(0, limit).map(t => ({ ...t, count: null, place: tagPlace(state, TAG_KEYS, t.slug) })),
        tagLabel: saucepanTagLabel, // the chosen chips' names
        tagsMore: matches.length > limit ? (q ? 'Load more matches' : 'Load more tags') : null,
        // the targets as orTargets gives them, named as the site names them
        tagTargets: (slug) => orTargets(state, TAG_KEYS, slug).map(({ target }) => ({
            target,
            label: 'group' in target ? (state.anyTags?.[target.group] || []).map(saucepanTagLabel).join(' or ') : saucepanTagLabel(target.tag),
        })),
        fandoms: fandomRows,
        chosen: {
            fandoms: [
                ...inc.map(id => ({ key: 'fandoms:remove', value: id, label: fandomName(id), state: 'inc' })),
                ...exc.map(id => ({ key: 'fandoms:remove', value: id, label: fandomName(id), state: 'exc' })),
            ],
        },
    };
}

function fandomNamer(ctx) {
    const names = new Map((ctx.fandoms?.() || []).map(f => [f.id, f.name]));
    return (id) => names.get(id) || id;
}

/**
 * @param {import('../browse-view.js').BrowseView} view
 * @param {object} ctx what the browse view knows
 * @param {() => boolean} ctx.signedIn whether there is a Saucepan session (Creators needs one)
 * @param {() => Iterable<string>} [ctx.discoveredTags] tag slugs seen in results
 * @param {() => Array<{id: string, name: string, searchTerms?: string}>|null} [ctx.fandoms] Saucepan's fandom list, null until loaded
 * @param {() => void} [ctx.loadFandoms] asks for the list; the view refreshes the sheet when it lands
 */
export function saucepanSheetSpec(view, ctx) {
    const normalize = (s) => normalizeSaucepanState(s).state;
    return {
        title: 'Search & filters',
        searchLabel: 'Search Saucepan',
        defaultLine: 'New (Unfiltered) · open definitions',
        sections: () => sections(!!ctx.signedIn()),
        reduce: (state, action) => {
            const next = reduceSaucepan(state, action);
            // never a creators filter without a session to answer it
            return !ctx.signedIn() && next.creators && next.creators !== 'all' ? { ...next, creators: 'all' } : next;
        },
        lookups: (state) => lookups(view, ctx, state),
        chips: (state) => saucepanChips(state, { tagLabel: saucepanTagLabel, fandomLabel: fandomNamer(ctx) }),
        normalize,
        onMore: (key) => {
            const p = pages.get(view);
            if (key !== 'tags' || !p) return;
            p.limit += TAG_PAGE;
            view.refreshFilterSheet?.();
        },
    };
}
