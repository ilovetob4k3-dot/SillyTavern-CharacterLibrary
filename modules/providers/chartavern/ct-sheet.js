// CharacterTavern's filter sheet: the site's own panel (sort, tags with counts, length, lorebook,
// original characters) and NSFW, which waits for a signed-in account. No live count.

import { CT_TAG_KEYS, CT_SORTS, CT_LENGTHS, normalizeCtState, reduceCt, ctChips, ctTagRows, ctLengthOf } from './ct-filters.js';

const normalize = (s) => normalizeCtState(s).state;

/** @param {{ catalogue: () => Array<{tag: string, count: number}> | null, signedIn: () => boolean }} ctx */
export function ctSheetSpec(view, ctx) {
    const sections = () => [
        { type: 'search', key: 'q', placeholder: 'Search CharacterTavern…' },
        {
            type: 'select', key: 'sort', label: 'Sort by', options: CT_SORTS,
            help: (st) => st.author ? 'A creator’s page lists their cards by this sort; the filters below wait until the By chip is off.' : null,
        },
        {
            type: 'tagPicker', ...CT_TAG_KEYS, findLabel: 'Find a tag… (-tag leaves it out)', emptyTitle: 'Tags, most cards first',
            noMatch: ctx.catalogue() ? 'No tag in the catalogue matches. Enter adds it as typed.' : 'Loading the tag catalogue…',
        },
        {
            type: 'group', title: 'Filters',
            sections: [
                { type: 'select', key: 'length', label: 'Length', options: CT_LENGTHS, shown: ctLengthOf },
                {
                    type: 'numbers', items: [
                        { key: 'minTokens', label: 'Min tokens', placeholder: 'any' },
                        { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
                    ],
                },
                {
                    type: 'switches', items: [
                        { key: 'hasLorebook', label: 'Has a lorebook' },
                        { key: 'isOC', label: 'Original characters only' },
                        {
                            key: 'nsfw', label: 'Show NSFW cards',
                            hint: ctx.signedIn() ? 'Your CharacterTavern account settings decide the rest' : 'Needs you signed in to CharacterTavern',
                        },
                    ],
                },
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
    return {
        title: 'Search & filters',
        searchLabel: 'Search CharacterTavern',
        defaultLine: 'Popular · SFW only',
        sections,
        reduce: reduceCt,
        lookups: (state) => ({ tags: ctTagRows(state, ctx.catalogue(), state._ui?.text?.tags) }),
        chips: (state) => ctChips(state, { signedIn: ctx.signedIn() }),
        normalize,
    };
}
