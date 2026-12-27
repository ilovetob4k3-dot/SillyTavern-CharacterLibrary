// JannyAI's filter sheet: the site's own filters (search, sort, tags, NSFW, low quality, tokens) and
// the rest its search index takes (tags to leave out, any-of groups, permanent tokens, a created
// date, names only, every word). No live count: the site is quick to rate-limit, so the sheet asks
// nothing until it closes. The tag counts come with each search's results.

import { DATE_PRESETS } from '../filter-sheet/sheet-kit.js';
import {
    JANNY_TAG_KEYS, JANNY_SORTS, JANNY_CONTENT, JANNY_MIN_TOKENS,
    normalizeJannyState, reduceJanny, jannyChips, jannyTagRows, jannyTagName,
} from './janny-filters.js';

const normalize = (s) => normalizeJannyState(s).state;

function sections() {
    return [
        { type: 'search', key: 'q', placeholder: 'Search JannyAI…' },
        {
            type: 'group', title: 'Words',
            sections: [{
                type: 'switches', items: [
                    { key: 'nameOnly', label: 'Names only', hint: 'Look for the words in card names, not descriptions' },
                    { key: 'allWords', label: 'Every word must match', hint: 'Otherwise the last words can be dropped to find more' },
                ],
            }],
        },
        {
            type: 'select', key: 'sort', label: 'Sort by', options: JANNY_SORTS,
            help: (st) => st.sort === 'relevant' && !String(st.q ?? '').trim() ? 'Relevant needs words to rank by; until then the latest come first.' : null,
        },
        { type: 'tagPicker', ...JANNY_TAG_KEYS, findLabel: 'Find a tag… (-tag leaves it out)', emptyTitle: 'Tags, most cards first', noMatch: 'No JannyAI tag matches.' },
        {
            type: 'group', title: 'Filters',
            sections: [
                { type: 'segmented', key: 'content', options: JANNY_CONTENT },
                {
                    type: 'numbers', items: [
                        { key: 'minTokens', label: 'Min tokens', placeholder: '0' },
                        { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
                    ],
                },
                {
                    type: 'numbers', items: [
                        { key: 'minPermanent', label: 'Min permanent tokens', placeholder: 'any' },
                        { key: 'maxPermanent', label: 'Max permanent tokens', placeholder: 'any' },
                    ],
                },
                { type: 'dateRange', key: 'created', label: 'Created', presets: DATE_PRESETS },
                { type: 'switches', items: [{ key: 'lowQuality', label: 'Show low-quality cards', hint: 'Hidden by default on JannyAI' }] },
            ],
        },
        {
            type: 'group', title: 'Character Library', note: 'stay as you leave them',
            sections: [{
                type: 'switches', items: [
                    { key: 'hideOwned', label: 'Hide owned', hint: 'Already in your library' },
                    { key: 'hidePossible', label: 'Hide possible matches', hint: 'Probably in your library' },
                ],
            }],
        },
        { type: 'saved' },
    ];
}

/**
 * @param {object} view the JannyAI browse view
 * @param {{ facets: () => object | null }} ctx the tag counts of the last search
 */
export function jannySheetSpec(view, ctx) {
    return {
        title: 'Search & filters',
        searchLabel: 'Search JannyAI',
        defaultLine: `Latest · SFW only · ${JANNY_MIN_TOKENS} tokens and up`,
        sections,
        reduce: reduceJanny,
        lookups: (state) => ({
            tags: jannyTagRows(state, ctx.facets(), state._ui?.text?.tags),
            tagLabel: jannyTagName,
        }),
        chips: jannyChips,
        normalize,
    };
}
