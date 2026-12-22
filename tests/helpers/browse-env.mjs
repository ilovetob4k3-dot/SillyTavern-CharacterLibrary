// Minimal browser stand-ins so a provider's browse module can load and run in node.
// No real DOM: getElementById returns null unless a test registers an element.

export function installBrowseEnv(settings = {}) {
    const store = new Map(Object.entries(settings));
    const elements = new Map();
    const fakeEl = () => ({
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
        style: {}, dataset: {}, appendChild() {}, insertAdjacentHTML() {}, setAttribute() {}, getAttribute() { return null; },
        children: [], innerHTML: '', value: '', checked: false,
    });
    globalThis.window = globalThis;
    globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
    globalThis.document = {
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null, querySelectorAll: () => [], createElement: fakeEl,
        addEventListener() {}, removeEventListener() {}, body: fakeEl(), documentElement: fakeEl(), head: fakeEl(),
    };
    globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
    globalThis.getSetting = (k) => store.get(k);
    globalThis.setSetting = (k, v) => store.set(k, v);
    globalThis.showToast = () => {};
    globalThis.escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return { store, elements, fakeEl };
}

/** Records the JSON bodies POSTed to a path, answering with an empty search page. */
export function recordingApi(match) {
    const calls = [];
    const fn = async (url, method = 'GET', body) => {
        if (String(url).includes(match)) calls.push(body);
        return { ok: true, status: 200, json: async () => ({ companions: [], total_count: 0 }), text: async () => '{}' };
    };
    return { calls, fn };
}
