// "Stay signed in" for Botbooru. Its sign-in is a token that lasts about 90 days; when the kept one
// is within a week of running out (or has), CL signs in again with the username and password the
// person let it keep, through cl-helper's login. Only while signed in: Clear Token stops it. Pure.

const LOGIN_PATH = '/plugins/cl-helper/botbooru-login';
const RENEW_WITHIN_MS = 7 * 86400000;

/** When a JWT runs out (ms), from its exp claim; null for anything else. */
export function jwtExpiresAt(token) {
    const part = typeof token === 'string' ? token.split('.')[1] : null;
    if (!part) return null;
    try {
        const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
        const json = typeof atob === 'function' ? atob(b64) : globalThis.Buffer.from(b64, 'base64').toString('utf8');
        const exp = Number(JSON.parse(json)?.exp);
        return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
    } catch {
        return null;
    }
}

/**
 * @param {{ getSetting: Function, setSettings: Function, apiRequest: Function, now?: () => number }} ctx
 * @returns {Promise<'renewed'|'not-due'|'signed-out'|'no-details'|'off'|'failed'>}
 */
export async function renewBotbooruIfDue({ getSetting, setSettings, apiRequest, now = Date.now }) {
    const token = getSetting('botbooruToken');
    if (!token) return 'signed-out';
    const ends = jwtExpiresAt(token);
    // a pasted token with no readable end is left alone
    if (ends == null || ends - now() > RENEW_WITHIN_MS) return 'not-due';
    if (getSetting('botbooruRememberCredentials') === false) return 'off';
    const username = getSetting('botbooruUsername');
    const password = getSetting('botbooruPassword');
    if (!username || !password) return 'no-details';
    try {
        const resp = await apiRequest(LOGIN_PATH, 'POST', { username, password });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.access_token) return 'failed';
        setSettings({ botbooruToken: data.access_token });
        return 'renewed';
    } catch {
        return 'failed';
    }
}
