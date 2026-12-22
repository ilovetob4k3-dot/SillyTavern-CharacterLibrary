// What a Saucepan search consists of, for saved searches and sticky Features. Pure (node-testable).

export const SAUCEPAN_SORT_OPTIONS = [
    { value: 'saucepan_new', label: '🆕 New' },
    { value: 'saucepan_trending', label: '🔥 Trending' },
    { value: 'saucepan_popular', label: '👑 Popular' },
];
export const SAUCEPAN_SORTS = SAUCEPAN_SORT_OPTIONS.map(o => o.value);

export const SAUCEPAN_DEFAULT_STATE = Object.freeze({
    sort: 'saucepan_new',
    query: '',
    tags: [],
    excludedTags: [],
    fandoms: [],
    excludedFandoms: [],
    nsfw: false,
    hideExtreme: false,
    hideOwned: false,
    hidePossible: false,
    showLocked: false,
    customProvidersOnly: false,
});

/** The Features-dropdown toggles: these persist on their own between visits. */
export const SAUCEPAN_FEATURE_KEYS = ['hideOwned', 'hidePossible', 'showLocked', 'customProvidersOnly'];

const LISTS = ['tags', 'excludedTags', 'fandoms', 'excludedFandoms'];
const FLAGS = ['nsfw', 'hideExtreme', 'hideOwned', 'hidePossible', 'showLocked', 'customProvidersOnly'];

const uniqueStrings = (v) => [...new Set((Array.isArray(v) ? v : []).map(x => String(x ?? '').trim()).filter(Boolean))];

/** @returns {{ state: object, dropped: string[] }} state with every key present; dropped = values that could not be used */
export function normalizeSaucepanState(raw) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const dropped = [];
    const state = { ...SAUCEPAN_DEFAULT_STATE };
    if (r.sort !== undefined) {
        if (SAUCEPAN_SORTS.includes(r.sort)) state.sort = r.sort;
        else dropped.push('sort');
    }
    if (r.query !== undefined) state.query = String(r.query ?? '').trim();
    for (const k of LISTS) state[k] = r[k] === undefined ? [] : uniqueStrings(r[k]);
    for (const k of FLAGS) if (r[k] !== undefined) state[k] = !!r[k];
    return { state, dropped };
}
