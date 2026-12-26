// CharacterTavern's sort names (the site, December 2026). Its own module so the pure filter state
// can use them without the network code.

export const CT_SORT_OPTIONS = {
    best: 'Best',
    new_noteworthy: 'New & Noteworthy',
    popular: 'Popular',
    most_liked: 'Top Rated',
    hidden_gems: 'Hidden Gems',
    newest: 'Newest',
    recently_updated: 'Recently Updated',
};
// Saved settings and older code may still hold the names from before the redesign.
const CT_OLD_SORTS = { most_popular: 'popular', trending: 'new_noteworthy', most_likes: 'most_liked' };

/** A sort name the site knows: the old names are translated, anything else is "best", as on the site. */
export function ctSort(sort) {
    const s = CT_OLD_SORTS[sort] || sort;
    return Object.hasOwn(CT_SORT_OPTIONS, s) ? s : 'best';
}
