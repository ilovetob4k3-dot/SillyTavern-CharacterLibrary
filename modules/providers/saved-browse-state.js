// Saved searches and sticky Features, per source, kept in one setting (browseSaved).
// Pure: every function takes a store ({ get(key), set(key, value) }), so it runs in node tests;
// in the browser the store is CoreAPI's getSetting / setSetting.
//
// browseSaved[providerId] = { features: {...}, searches: { [name]: { v: 1, savedAt, state } } }

export const BROWSE_SAVED_KEY = 'browseSaved';
const NAME_MAX = 60;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function readAll(store) {
    const raw = store.get(BROWSE_SAVED_KEY);
    return isObj(raw) ? raw : {};
}

function readProvider(store, providerId) {
    const p = readAll(store)[providerId];
    return {
        ...(isObj(p) ? p : {}),
        features: isObj(p?.features) ? p.features : {},
        searches: isObj(p?.searches) ? p.searches : {},
    };
}

// Always a fresh copy of the whole object: the settings layer may hold on to the old one.
function writeProvider(store, providerId, next) {
    store.set(BROWSE_SAVED_KEY, { ...readAll(store), [providerId]: next });
}

const cleanName = (name) => String(name ?? '').trim().slice(0, NAME_MAX);

export function readFeatures(store, providerId) {
    return { ...readProvider(store, providerId).features };
}

export function writeFeatures(store, providerId, features) {
    const cur = readProvider(store, providerId);
    writeProvider(store, providerId, { ...cur, features: { ...(isObj(features) ? features : {}) } });
}

export function listSearches(store, providerId) {
    const { searches } = readProvider(store, providerId);
    return Object.entries(searches)
        .filter(([, e]) => isObj(e))
        .map(([name, e]) => ({ name, savedAt: e.savedAt || '', state: isObj(e.state) ? e.state : {} }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

export function getSearch(store, providerId, name) {
    const e = readProvider(store, providerId).searches[name];
    return isObj(e) ? e : null;
}

export function saveSearch(store, providerId, name, state, now = new Date()) {
    const clean = cleanName(name);
    if (!clean) return { ok: false, error: 'empty-name' };
    const cur = readProvider(store, providerId);
    const replaced = Object.prototype.hasOwnProperty.call(cur.searches, clean);
    const entry = { v: 1, savedAt: now.toISOString(), state };
    writeProvider(store, providerId, { ...cur, searches: { ...cur.searches, [clean]: entry } });
    return { ok: true, name: clean, replaced };
}

export function deleteSearch(store, providerId, name) {
    const cur = readProvider(store, providerId);
    if (!Object.prototype.hasOwnProperty.call(cur.searches, name)) return false;
    const searches = { ...cur.searches };
    delete searches[name];
    writeProvider(store, providerId, { ...cur, searches });
    return true;
}

/**
 * Copies cardex's old presets in under its provider id (cardex registers as 'cardexzip'); never
 * overwrites a shared entry, leaves cardexPresets as is.
 */
export function migrateCardexPresets(store, providerId = 'cardexzip') {
    const old = store.get('cardexPresets');
    if (!isObj(old)) return 0;
    const cur = readProvider(store, providerId);
    // Once only: a preset the user deletes afterwards must not come back
    if (cur.migratedPresets) return 0;
    const searches = { ...cur.searches };
    let copied = 0;
    for (const [rawName, state] of Object.entries(old)) {
        const name = cleanName(rawName);
        if (!name || !isObj(state) || Object.prototype.hasOwnProperty.call(searches, name)) continue;
        searches[name] = { v: 1, savedAt: '', state };
        copied++;
    }
    writeProvider(store, providerId, { ...cur, searches, migratedPresets: true });
    return copied;
}
