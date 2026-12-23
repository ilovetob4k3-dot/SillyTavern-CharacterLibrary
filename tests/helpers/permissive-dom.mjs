// A DOM stand-in where every getElementById answers: an element is made the first time its id is
// asked for, records its listeners, and keeps whatever the page writes to it. Enough for a browse
// view's preview and import code to run in node; layout and markup parsing are not modelled.

import { installBrowseEnv } from './browse-env.mjs';

function classList() {
    const set = new Set();
    return {
        add: (...c) => c.forEach(x => set.add(x)),
        remove: (...c) => c.forEach(x => set.delete(x)),
        toggle: (c, on) => { const want = on === undefined ? !set.has(c) : !!on; if (want) set.add(c); else set.delete(c); return want; },
        contains: (c) => set.has(c),
    };
}

export function makeElement(id = '') {
    const listeners = {};
    const el = {
        id, style: {}, dataset: {}, classList: classList(), children: [],
        innerHTML: '', textContent: '', value: '', checked: false, disabled: false, title: '', src: '', href: '',
        scrollTop: 0, offsetTop: 0, offsetHeight: 0, clientHeight: 0, scrollHeight: 0,
        firstChild: null, firstElementChild: null, parentNode: null,
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
        /** Runs this element's listeners for `type`, as a real event on it would. */
        dispatch(type, extra = {}) {
            const ev = { type, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...extra };
            for (const fn of [...(listeners[type] || [])]) fn(ev);
        },
        click() { if (!el.disabled) el.dispatch('click'); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        appendChild(c) { el.children.push(c); return c; },
        insertBefore(c) { el.children.unshift(c); return c; },
        insertAdjacentHTML() {},
        setAttribute(k, v) { el[k] = v; },
        getAttribute(k) { return el[k] ?? null; },
        removeAttribute(k) { delete el[k]; },
        remove() {},
        closest() { return null; },
        contains() { return false; },
        focus() {}, blur() {}, scrollTo() {}, scrollIntoView() {},
        getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
    return el;
}

/**
 * installBrowseEnv, plus a document whose getElementById always finds an element.
 * @returns {{ store: Map, el: (id: string) => object, toasts: Array<[string, string]> }}
 */
export function installPermissiveDom(settings = {}) {
    const env = installBrowseEnv(settings);
    const els = new Map();
    const el = (id) => { if (!els.has(id)) els.set(id, makeElement(id)); return els.get(id); };
    document.getElementById = el;
    document.createElement = () => makeElement();
    document.body = makeElement('body');
    globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    globalThis.CSS = { escape: (s) => String(s).replace(/"/g, '\\"') };
    globalThis.onElement = (id, event, handler) => { el(id).addEventListener(event, handler); return true; };
    const toasts = [];
    globalThis.showToast = (message, type = 'info') => { toasts.push([type, String(message)]); };
    return { store: env.store, el, toasts };
}
