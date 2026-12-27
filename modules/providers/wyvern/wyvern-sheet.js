// Wyvern's filter sheet: Browse or Following, then the site's own options (sort, order, tags with
// counts, token count, rating, has NPCs, verified creator) and the API's extras (tags to leave out,
// one card per creator). Following takes only what CL checks on the cards. No live count.

import {
    WY_TAG_KEYS, WY_SORTS, WY_CONTENT, wyOrders, wyOrdered, normalizeWyState, reduceWy, wyChips, wyTagRows,
} from './wyvern-filters.js';

const normalize = (s) => normalizeWyState(s).state;

/** @param {{ catalogue: () => Array<{tag: string, count: number|null}> | null, signedIn: () => boolean }} ctx */
export function wyvernSheetSpec(view, ctx) {
    const cardChecks = {
        type: 'switches', items: [
            { key: 'hasLorebook', label: 'Has a lorebook', hint: 'Checked on the cards that load' },
            { key: 'hasAltGreetings', label: 'Has alternate greetings', hint: 'Checked on the cards that load' },
        ],
    };
    const sections = (st = {}) => {
        const browse = st.view !== 'following';
        const signedIn = ctx.signedIn();
        return [
            {
                type: 'segmented', key: 'view',
                options: [{ value: 'browse', label: 'Browse' }, { value: 'following', label: 'Following' }],
                help: (s) => s.view === 'following' ? 'New cards from the creators you follow (needs you logged in). The feed takes no words, tags or sort.' : null,
            },
            ...(browse ? [
                { type: 'search', key: 'q', placeholder: 'Search Wyvern…' },
                {
                    type: 'select', key: 'sort', label: 'Sort by', options: WY_SORTS,
                    help: (s) => {
                        if (s.sort === 'recommended') return signedIn ? 'Picked for your Wyvern account. It takes no words, tags or filters.' : 'Needs you logged in to Wyvern.';
                        if (s.sort === 'relevance') return 'Ranks by how well cards match your words.';
                        if (s.sort === 'popular') return 'Wyvern’s trending list is short: about 30 cards in all. Top chatted ranks the whole catalogue.';
                        return null;
                    },
                },
                ...(wyOrdered(st.sort) ? [{ type: 'segmented', key: 'order', options: wyOrders(st.sort) }] : []),
                {
                    type: 'tagPicker', ...WY_TAG_KEYS, findLabel: 'Find a tag… (-tag leaves it out)', emptyTitle: 'Tags, most cards first',
                    noMatch: ctx.catalogue() ? 'No tag in the catalogue matches. Enter adds it as typed.' : 'Loading the tag catalogue…',
                },
            ] : []),
            {
                type: 'group', title: 'Filters',
                sections: browse ? [
                    {
                        type: 'numbers', items: [
                            { key: 'minTokens', label: 'Min tokens', placeholder: 'any' },
                            { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
                        ],
                    },
                    {
                        type: 'segmented', key: 'content', options: WY_CONTENT,
                        help: (s) => {
                            if (s.content === 'sfw') return null;
                            const only = s.content === 'all' ? '' : ` Only cards rated ${s.content === 'mature' ? 'Mature' : 'Explicit'}.`;
                            return signedIn
                                ? `Your Wyvern account’s Show NSFW setting has to be on.${only}`
                                : `Needs you logged in to Wyvern, with Show NSFW on in your account.${only}`;
                        },
                    },
                    {
                        type: 'switches', items: [
                            { key: 'hasNpcs', label: 'Has NPCs' },
                            { key: 'verifiedCreator', label: 'Verified creators only' },
                            { key: 'onePerCreator', label: 'One card per creator' },
                        ],
                    },
                    cardChecks,
                ] : [cardChecks],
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
    };
    return {
        title: 'Search & filters',
        searchLabel: 'Search Wyvern',
        defaultLine: 'Top chatted · SFW only',
        sections,
        reduce: (state, action) => reduceWy(state, action, { catalogue: ctx.catalogue() || [] }),
        lookups: (state) => ({ tags: wyTagRows(state, ctx.catalogue(), state._ui?.text?.tags) }),
        chips: (state) => wyChips(state, { signedIn: ctx.signedIn() }),
        normalize,
    };
}
