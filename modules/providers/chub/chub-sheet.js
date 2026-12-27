// Chub's filter sheet: Browse or Following, then the site's own filters. Following is a feed CL sorts
// and filters itself, so there the sheet offers what the feed can check (words, tags, NSFW, three
// must-haves, favorites, hide owned) and its own sort. No live count.

import {
    CHUB_TAG_KEYS, CHUB_SORTS, CHUB_DAYS, CHUB_CONTENT, CHUB_LANGUAGES, CHUB_NEEDS, CHUB_TIMELINE_SORTS, CHUB_TIMELINE_NEEDS,
    normalizeChubState, reduceChub, chubChips, chubTagRows, chubAiRatingApplies,
} from './chub-filters.js';

const normalize = (s) => normalizeChubState(s).state;
const NEED_HINTS = {
    images: 'A picture gallery', lore: 'Any lorebook', loreEmbedded: 'A lorebook inside the card', loreLinked: 'A lorebook linked to it',
    greetings: 'More than one first message', examples: 'Example dialogues', customPrompt: 'A custom system prompt', expressions: 'Expression pictures',
};

/**
 * @param {object} view the Chub browse view
 * @param {{ catalogue: () => Array|null, found: () => Array, author: () => string, signedIn: () => boolean }} ctx
 */
export function chubSheetSpec(view, ctx) {
    const sections = (st = {}) => {
        const browse = st.view !== 'timeline';
        const needs = CHUB_NEEDS.filter(([key]) => browse || CHUB_TIMELINE_NEEDS.includes(key));
        return [
            {
                type: 'segmented', key: 'view',
                options: [{ value: 'browse', label: 'Browse' }, { value: 'timeline', label: 'Following' }],
                help: (s) => s.view === 'timeline'
                    ? 'New cards from the creators you follow (needs your Chub token). The filters here sort and narrow what the feed brought.'
                    : null,
            },
            { type: 'search', key: 'q', placeholder: browse ? 'Search Chub…' : 'Find in the feed…' },
            ...(browse ? [
                {
                    type: 'select', key: 'sort', label: 'Sort by', options: CHUB_SORTS,
                    help: (s) => ctx.author() ? 'A creator’s page keeps its own sort (above the grid).' : null,
                },
                { type: 'select', key: 'days', label: 'Time', options: CHUB_DAYS.map(o => ({ value: String(o.value), label: o.label })), shown: (s) => String(s.days),
                    help: (s) => String(s.q ?? '').trim() ? 'Words look through all time, as on Chub.' : null },
                { type: 'switches', items: [{ key: 'asc', label: 'Ascending', hint: 'Lowest first' }] },
            ] : [
                { type: 'select', key: 'timelineSort', label: 'Sort the feed', options: CHUB_TIMELINE_SORTS },
            ]),
            { type: 'tagPicker', ...CHUB_TAG_KEYS, findLabel: 'Find a tag… (-tag leaves it out)', emptyTitle: 'Chub’s most used tags', noMatch: 'No tag matches. Enter adds it as typed.' },
            ...(browse ? [{ type: 'switches', items: [{ key: 'anyTag', label: 'Any of the + tags is enough', hint: 'Otherwise a card needs every one' }] }] : []),
            {
                type: 'group', title: 'Content',
                sections: [
                    { type: 'segmented', key: 'content', options: browse ? CHUB_CONTENT : CHUB_CONTENT.slice(0, 2) },
                    ...(browse && st.content !== 'sfw' ? [{ type: 'switches', items: [{ key: 'nsfl', label: 'Include NSFL', hint: 'Chub’s most extreme cards' }] }] : []),
                    ...(browse ? [{ type: 'select', key: 'language', label: 'Language', options: CHUB_LANGUAGES }] : []),
                ],
            },
            ...(browse ? [{
                type: 'group', title: 'Size and quality',
                sections: [
                    {
                        type: 'numbers', items: [
                            { key: 'minTokens', label: 'Min tokens', placeholder: '0' },
                            { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
                        ],
                    },
                    {
                        type: 'numbers', items: [{ key: 'minAiRating', label: 'Min AI score (0–100)', placeholder: 'off' }],
                        help: (s) => s.minAiRating && !chubAiRatingApplies(s, { author: ctx.author() })
                            ? 'Chub ignores the AI score for Trending, Recent hits and a week or less of time. It scores cards about two weeks after upload.'
                            : 'Chub’s automatic quality score, not the stars. New cards have none yet.',
                    },
                ],
            }] : []),
            {
                type: 'group', title: 'A card must have',
                sections: [{ type: 'switches', items: needs.map(([key, , label]) => ({ key, label, hint: NEED_HINTS[key] })) }],
            },
            {
                type: 'group', title: 'Character Library', note: 'stay as you leave them',
                sections: [{
                    type: 'switches', items: [
                        ...(browse ? [{ key: 'forks', label: 'Show forks', hint: 'Copies of other cards' }] : []),
                        { key: 'favorites', label: 'Only my favorites', hint: ctx.signedIn() ? 'The cards you favorited on Chub' : 'Needs your Chub token' },
                        { key: 'hideOwned', label: 'Hide owned', hint: 'Already in your library' },
                        { key: 'hidePossible', label: 'Hide possible matches', hint: 'Probably in your library' },
                    ],
                }],
            },
            { type: 'saved' },
        ];
    };
    return {
        title: 'Search & filters',
        searchLabel: 'Search Chub',
        defaultLine: 'Downloads · past week · SFW only',
        sections,
        reduce: reduceChub,
        lookups: (state) => ({ tags: chubTagRows(state, ctx.catalogue(), state._ui?.text?.tags, ctx.found()) }),
        chips: (state) => chubChips(state, { author: ctx.author() }),
        normalize,
        onLookup: (key, text) => { if (key === 'tags') ctx.lookupTags?.(text); },
    };
}
