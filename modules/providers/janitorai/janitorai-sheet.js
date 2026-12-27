// JanitorAI's filter sheet: Browse or Following, then the site's panel (availability, sort, messages,
// tokens, proxy) and the API's extras (tags to leave out, creators' own tags typed into the tag box).
// The Following feed takes availability only; CL hides owned and no-proxy cards there itself.

import { JA_TAG_KEYS, JA_SORTS, JA_CONTENT, JA_BOUND_MODES, normalizeJaState, reduceJa, jaChips, jaTagRows } from './janitorai-filters.js';

const normalize = (s) => normalizeJaState(s).state;

/** @param {{ catalogue: () => Array<{id: number, name: string}> }} ctx */
export function janitoraiSheetSpec(view, ctx) {
    const tagName = (id) => ctx.catalogue().find(t => String(t.id) === String(id))?.name;
    const sections = (st = {}) => {
        const browse = st.view !== 'following';
        return [
            {
                type: 'segmented', key: 'view',
                options: [{ value: 'browse', label: 'Browse' }, { value: 'following', label: 'Following' }],
                help: (s) => s.view === 'following' ? 'New cards from the creators you follow (needs you signed in). The feed takes no words, tags or sort.' : null,
            },
            ...(browse ? [
                { type: 'search', key: 'q', placeholder: 'Search JanitorAI…' },
                {
                    type: 'select', key: 'sort', label: 'Sort by', options: JA_SORTS,
                    help: (s) => String(s.q ?? '').trim() && s.sort !== 'relevance' ? 'A ranked sort over words shows only what matches and ranks now.' : null,
                },
                {
                    type: 'tagPicker', ...JA_TAG_KEYS, findLabel: 'Find a tag, or type a creators’ tag… (-tag leaves it out)',
                    emptyTitle: 'JanitorAI tags', noMatch: 'No JanitorAI tag matches. Enter adds it as a creators’ tag.',
                },
            ] : []),
            {
                type: 'group', title: 'Filters',
                sections: [
                    { type: 'segmented', key: 'content', options: JA_CONTENT, help: (s) => s.content === 'nsfw' ? 'Only cards the site marks Limited (NSFW).' : null },
                    ...(browse ? [
                        { type: 'select', key: 'messagesMode', label: 'Messages', options: JA_BOUND_MODES },
                        { type: 'numbers', items: [{ key: 'messages', label: 'Number of messages', placeholder: 'any' }] },
                        { type: 'select', key: 'tokensMode', label: 'Tokens', options: JA_BOUND_MODES },
                        { type: 'numbers', items: [{ key: 'tokens', label: 'Number of tokens', placeholder: 'any' }] },
                    ] : []),
                    { type: 'switches', items: [{ key: 'proxy', label: 'Proxy allowed only', hint: 'Cards you can use with your own API' }] },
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
    };
    return {
        title: 'Search & filters',
        searchLabel: 'Search JanitorAI',
        defaultLine: 'Popular · SFW only',
        sections,
        reduce: (state, action) => reduceJa(state, action, { catalogue: ctx.catalogue() }),
        lookups: (state) => ({
            tags: jaTagRows(state, ctx.catalogue(), state._ui?.text?.tags),
            tagLabel: (t) => (t.startsWith('c:') ? `${t.slice(2)} (creators’ tag)` : tagName(t)),
        }),
        chips: (state) => jaChips(state, { tagName }),
        normalize,
    };
}
