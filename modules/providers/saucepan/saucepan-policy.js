// Which Saucepan companions allow custom (unvetted) providers. Search results don't carry the
// policy, so each companion's detail is looked up, a few at a time, and remembered. Pure.

const DAY_MS = 24 * 3600 * 1000;
const RATE_LIMIT_WAIT_MS = 5000;
const SLOW_CONCURRENCY = 2;
const MAX_429_RETRIES = 3;

/** Only this policy lets a custom provider run on someone else's companion. */
export function allowsCustomProviders(profile) {
    return profile === 'custom_and_vetted';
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

    function known(id) {
        const e = cache[id];
        if (!fresh(e)) return undefined;
        return allowsCustomProviders(e.p) ? 'yes' : 'no';
    }

    function remember(id, profile) {
        cache[id] = { p: String(profile ?? ''), t: now() };
        const ids = Object.keys(cache);
        if (ids.length > max) {
            ids.sort((a, b) => (cache[a].t || 0) - (cache[b].t || 0));
            const next = {};
            for (const k of ids.slice(ids.length - max)) next[k] = cache[k];
            cache = next;
        }
        store.set({ ...cache });
    }

    function check(ids, onAnswer) {
        let cancelled = false;
        const queue = [...new Set(ids)].filter(id => id && known(id) === undefined);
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
                    onAnswer(id, 'unknown');
                }
            }
        }

        const done = Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i))).then(() => {});
        return { cancel() { cancelled = true; }, done };
    }

    return { known, check };
}
