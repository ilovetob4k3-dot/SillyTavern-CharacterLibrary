// Signing in on a site's own page, in the CL phone app's sign-in window. CL opens the window
// (window.TavernDroidNative.openSiteBrowser), the app fires APP_SIGNIN_CLOSED_EVENT when the person
// taps Done, and cl-helper (1.17.0+) reads back what the site left in the app's browser: a session
// cookie or a stored token. Only inside a CL app build that has the window; elsewhere the sources
// keep their paste boxes.

export const APP_SIGNIN_CLOSED_EVENT = 'jiuguan-signin-closed';
const READ_PATH = '/plugins/cl-helper/app-signin-read';

/** The app's page bridge: on this window, or on SillyTavern's page when CL is its iframe. */
function bridgeOf(win) {
    if (typeof win?.TavernDroidNative?.openSiteBrowser === 'function') return win.TavernDroidNative;
    try {
        const top = win?.top;
        if (top && top !== win && typeof top.TavernDroidNative?.openSiteBrowser === 'function') return top.TavernDroidNative;
    } catch { /* another origin's top */ }
    return null;
}

/** True inside a CL app build that can open a site's sign-in window. */
export function appSigninAvailable(win = globalThis.window) {
    return !!bridgeOf(win);
}

/**
 * Opens the app's sign-in window for `site` ('chartavern' | 'chub').
 * @returns {Promise<boolean>} true once the person closes it; false at once if it could not open
 */
export function openAppSignin(site, win = globalThis.window) {
    if (!appSigninAvailable(win)) return Promise.resolve(false);
    // CL runs in an iframe of SillyTavern's page; the app may tell the page, the frame, or both
    const targets = [win];
    try { if (win.top && win.top !== win) targets.push(win.top); } catch { /* another origin's top */ }
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            for (const t of targets) t.removeEventListener(APP_SIGNIN_CLOSED_EVENT, onClosed);
            resolve(value);
        };
        const onClosed = (e) => { if (e?.detail?.site === site) finish(true); };
        for (const t of targets) t.addEventListener(APP_SIGNIN_CLOSED_EVENT, onClosed);
        let opened = false;
        try { opened = bridgeOf(win).openSiteBrowser(site) === true; } catch { opened = false; }
        if (!opened) finish(false);
    });
}

/**
 * What the app's browser holds for `site`, through cl-helper.
 * @param {(url: string, method?: string, body?: object) => Promise<Response>} apiRequest CoreAPI.apiRequest
 * @returns {Promise<{ok: true, value: string, expires?: number} | {ok: false, signedIn?: false, error?: string}>}
 *   signedIn false: the site has no sign-in in the app's browser yet
 */
export async function readAppSignin(apiRequest, site) {
    try {
        const resp = await apiRequest(READ_PATH, 'POST', { site });
        if (resp.status === 404) return { ok: false, error: 'Update cl-helper (Settings → Info) to sign in through the app.' };
        const data = await resp.json().catch(() => null);
        if (data && typeof data === 'object') return data;
        return { ok: false, error: `cl-helper answered HTTP ${resp.status}` };
    } catch (e) {
        return { ok: false, error: e.message };
    }
}
