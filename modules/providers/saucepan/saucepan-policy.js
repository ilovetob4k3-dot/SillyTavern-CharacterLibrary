// Which Saucepan companions allow custom (unvetted) providers. Search results don't carry the
// policy, so each companion's detail is looked up, a few at a time, and remembered. Pure.

const DAY_MS = 24 * 3600 * 1000;
const RATE_LIMIT_WAIT_MS = 5000;
const SLOW_CONCURRENCY = 2;
const MAX_429_RETRIES = 3;
// A lookup that failed (403 on a private companion, an outage) is not retried on every render.
const FAIL_COOLDOWN_MS = 5 * 60 * 1000;

/** Only this policy lets a custom provider run on someone else's companion. */
export function allowsCustomProviders(profile) {
    return profile === 'custom_and_vetted';
}

const hitId = (h) => String(h?.character_id || h?.id || '');

/** Hits carry the creator as creator_id once normalized (author_id on raw rows). */
export function isOwnHit(hit, me) {
    return !!me?.id && String(hit?.creator_id || hit?.author_id || '') === me.id;
}

/**
 * The hits the "Custom providers allowed" filter keeps. Until the signed-in user is known
 * (me === undefined) nothing is hidden, so the user's own companions never drop out early.
 */
export function filterPolicyHits(hits, { known, me }) {
    if (me === undefined) return hits;
    return hits.filter(h => isOwnHit(h, me) || known(hitId(h)) !== 'no');
}

/**
 * @param {object} o
 * @param {(id: string) => Promise<string>} o.fetchProfile  resolves the companion's providers_profile
 * @param {{ get(): any, set(v: any): void }} o.store      persisted { [id]: { p, t } }
 * @returns {{ known(id): 'yes'|'no'|undefined, check(ids, onAnswer): { cancel(): void, done: Promise<void> } }}
 */
export function createPolicyLookup({
    fetchProfile, store, now = Date.now, ttlMs = 7 * DAY_MS, max = 5000, concurrency = 4,
    sleep = (ms) => new Promise(r => setTimeout(r, ms)),
}) {
    const raw = store.get();
    let cache = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};

    const fresh = (e) => !!e && typeof e.t === 'number' && now() - e.t < ttlMs;
    const failedAt = new Map();
    const coolingDown = (id) => failedAt.has(id) && now() - failedAt.get(id) < FAIL_COOLDOWN_MS;

    function known(id) {
        const e = cache[id];
        if (!fresh(e)) return undefined;
        return allowsCustomProviders(e.p) ? 'yes' : 'no';
    }

    function remember(id, profile) {
        cache[id] = { p: String(profile ?? ''), t: now() };
        failedAt.delete(id);
        const ids = Object.keys(cache);
        if (ids.length > max) {
            ids.sort((a, b) => (cache[a].t || 0) - (cache[b].t || 0));
            const next = {};
            for (const k of ids.slice(ids.length - max)) next[k] = cache[k];
            cache = next;
        }
    }

    /** Ids that need a lookup: not known, not failed recently. */
    function pending(ids) {
        return [...new Set(ids)].filter(id => id && known(id) === undefined && !coolingDown(id));
    }

    function check(ids, onAnswer) {
        let cancelled = false;
        const queue = pending(ids);
        const retries = new Map();
        let limit = concurrency;
        let pause = null;

        async function worker(index) {
            while (!cancelled && queue.length) {
                if (pause) await pause;
                if (cancelled || index >= limit) return;
                const id = queue.shift();
                if (id === undefined) return;
                try {
                    const profile = await fetchProfile(id);
                    if (cancelled) return;
                    remember(id, profile);
                    onAnswer(id, allowsCustomProviders(profile) ? 'yes' : 'no');
                } catch (e) {
                    if (cancelled) return;
                    const n = retries.get(id) || 0;
                    if (e?.status === 429 && n < MAX_429_RETRIES) {
                        retries.set(id, n + 1);
                        limit = Math.min(limit, SLOW_CONCURRENCY);
                        queue.unshift(id);
                        if (!pause) pause = sleep(RATE_LIMIT_WAIT_MS).then(() => { pause = null; });
                        continue;
                    }
                    failedAt.set(id, now());
                    onAnswer(id, 'unknown');
                }
            }
        }

        // One write per check: the cache can hold thousands of entries.
        const done = Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i))).then(() => { store.set({ ...cache }); });
        return { cancel() { cancelled = true; }, done };
    }

    return { known, pending, check };
}
