// Runs a provider's real importCharacter in node. The network edges are faked: cl-helper routes
// (window.apiRequest, answered by `routes`), the avatar download and SillyTavern's import endpoint
// (fetch), and the card-into-PNG step (which records the card that would have been saved).

import { installPermissiveDom } from './permissive-dom.mjs';

// 1x1 PNG: small enough that the importer keeps it as is (no canvas in node).
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

/**
 * @param {Object} settings - CL settings for getSetting
 * @returns {Promise<{ dom, CoreAPI, routes: Map<string, Function>, calls: Array<{url, body}>, saved: Object[], toasts: Array<[string, string]>, st: {fail: boolean}, initProvider: (p) => Promise<void> }>}
 */
export async function installImportEnv(settings = {}) {
    const dom = installPermissiveDom(settings);
    const CoreAPI = (await import('../../modules/core-api.js')).default;
    CoreAPI.isUrlSafeForDownload = () => ({ ok: true });
    const routes = new Map();
    const calls = [];
    window.apiRequest = async (url, method = 'GET', body = null, opts = {}) => {
        url = String(url);
        calls.push({ url, method, body });
        for (const [part, answer] of routes) if (url.includes(part)) return answer(body, opts, url);
        return json({});
    };
    // st.fail: SillyTavern's import endpoint refuses the card; st.failTimes: only the next n imports.
    // st.imports: the file names sent to it, in order.
    // st.pngCard: the card embedded in the picture a site serves, if any.
    const st = { fail: false, failTimes: 0, imports: [], pngCard: null };
    globalThis.fetch = async (url, init = {}) => {
        url = String(url);
        if (url.includes('/api/characters/import')) {
            st.imports.push(init.body?.get?.('preserved_name') || init.body?.get?.('avatar')?.name || '');
            const refuse = st.fail || st.failTimes > 0;
            if (st.failTimes > 0) st.failTimes--;
            return refuse
                ? new Response('disk full', { status: 500 })
                : new Response(JSON.stringify({ file_name: 'imported' }), { status: 200 });
        }
        return new Response(TINY_PNG, { status: 200 });
    };
    const saved = [];
    const toasts = [];
    const fakeApi = {
        embedCharacterDataInPng: (png, card) => { saved.push(structuredClone(card)); return new Uint8Array(png); },
        extractCharacterDataFromPng: () => structuredClone(st.pngCard),
        getCSRFToken: () => 'csrf',
        showToast: (message, type = 'info') => { toasts.push([type, String(message)]); },
        debugLog() {},
        getSetting: (k) => dom.store.get(k),
        apiRequest: (...a) => window.apiRequest(...a),
    };
    return {
        dom, CoreAPI, routes, calls, saved, toasts, st,
        initProvider: (provider) => provider.init(fakeApi),
    };
}
