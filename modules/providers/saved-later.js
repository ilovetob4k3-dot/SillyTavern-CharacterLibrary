// Saved for later: cards kept to come back to, without downloading them. One list for every source,
// newest first, in one setting. Pure: every function takes a store ({ get(key), set(key, value) }),
// so it runs in node tests; in the browser the store is CoreAPI's getSetting / setSetting.
//
// browseSavedLater = { v: 1, items: [{ id: 'providerId:key', providerId, providerName, key, name,
//                                      creator, image, savedAt, preview }] }
// `preview` is the source's own card object (what a tap on the card opens), slimmed to stay small.

export const SAVED_LATER_KEY = 'browseSavedLater';
/** Past this a new card is refused; nothing is ever dropped to make room. */
export const SAVED_LATER_MAX = 300;

const TEXT_MAX = 1000;
const LIST_MAX = 40;
const DEPTH_MAX = 4;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const idOf = (providerId, key) => `${providerId}:${key}`;
const isCard = (c) => isObj(c) && typeof c.id === 'string' && !!c.providerId && c.key != null && c.key !== '';
const newestFirst = (a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''));

function readItems(store) {
    const raw = store.get(SAVED_LATER_KEY);
    return Array.isArray(raw?.items) ? raw.items.filter(isCard) : [];
}

// Always a fresh object: the settings layer may hold on to the old one.
function writeItems(store, items) {
    store.set(SAVED_LATER_KEY, { v: 1, items });
}

/** Every saved card, newest first; `providerId` keeps one source's. */
export function listSaved(store, { providerId } = {}) {
    const items = readItems(store);
    return providerId ? items.filter(c => c.providerId === providerId) : items;
}

export function isSaved(store, providerId, key) {
    const id = idOf(providerId, key);
    return readItems(store).some(c => c.id === id);
}

/**
 * Keeps a card. A card already kept stays as it was.
 * @returns {{ ok: true, card: object, already?: true } | { ok: false, error: 'no-key' | 'full' }}
 */
export function saveCard(store, card, now = new Date()) {
    const { providerId, key } = card || {};
    if (!providerId || key == null || key === '') return { ok: false, error: 'no-key' };
    const items = readItems(store);
    const id = idOf(providerId, key);
    const had = items.find(c => c.id === id);
    if (had) return { ok: true, card: had, already: true };
    if (items.length >= SAVED_LATER_MAX) return { ok: false, error: 'full' };
    const entry = {
        id, providerId, providerName: card.providerName || providerId, key: String(key),
        name: String(card.name || ''), creator: String(card.creator || ''), image: String(card.image || ''),
        savedAt: now.toISOString(), preview: slimPreview(card.preview ?? null),
    };
    writeItems(store, [entry, ...items]);
    return { ok: true, card: entry };
}

/** Takes one card out; returns it (for Undo), or null when it was not kept. */
export function unsaveCard(store, providerId, key) {
    return removeSaved(store, [idOf(providerId, key)])[0] ?? null;
}

/** Takes the cards with these ids out; returns the ones it took. */
export function removeSaved(store, ids) {
    const drop = new Set(ids);
    const items = readItems(store);
    const gone = items.filter(c => drop.has(c.id));
    if (gone.length) writeItems(store, items.filter(c => !drop.has(c.id)));
    return gone;
}

/** Puts cards back (Undo), each where its save time puts it. One kept again meanwhile stays as it is now. */
export function restoreSaved(store, cards) {
    const items = readItems(store);
    const have = new Set(items.map(c => c.id));
    const back = (cards || []).filter(c => isCard(c) && !have.has(c.id));
    if (back.length) writeItems(store, [...items, ...back].sort(newestFirst));
}

/** The source tabs: each source that has saved cards, with how many, by name. */
export function savedSources(items) {
    const by = new Map();
    for (const c of items) {
        const s = by.get(c.providerId) || { providerId: c.providerId, name: c.providerName || c.providerId, count: 0 };
        s.count++;
        by.set(c.providerId, s);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A sorted copy: 'newest' (saved), 'oldest' (saved) or 'name'. */
export function sortSaved(items, mode = 'newest') {
    const copy = [...items];
    if (mode === 'name') return copy.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }));
    copy.sort(newestFirst);
    return mode === 'oldest' ? copy.reverse() : copy;
}

/**
 * A small plain copy of a source's card object, safe to keep in settings: text over 1000 characters
 * and lists over 40 items are cut, parts deeper than four levels are left empty, and anything that
 * is not plain data (functions) is dropped. Dates become ISO strings.
 */
export function slimPreview(value, depth = 0) {
    if (value === null) return null;
    if (typeof value === 'string') return value.length > TEXT_MAX ? value.slice(0, TEXT_MAX) : value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'boolean') return value;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (Array.isArray(value)) {
        if (depth >= DEPTH_MAX) return [];
        return value.slice(0, LIST_MAX).map(v => slimPreview(v, depth + 1)).filter(v => v !== undefined);
    }
    if (typeof value === 'object') {
        const out = {};
        if (depth >= DEPTH_MAX) return out;
        for (const [k, v] of Object.entries(value)) {
            const s = slimPreview(v, depth + 1);
            if (s !== undefined) out[k] = s;
        }
        return out;
    }
    return undefined; // functions, symbols, undefined, bigints
}
