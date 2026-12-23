// A DOM stand-in where getElementById answers for every id: an element is made the first time its
// id is asked for, records its listeners, and keeps whatever the page writes to it. Enough for a
// browse view's preview and import code to run in node; layout and markup parsing are not modelled,
// except that (1) markup written into a createElement() container becomes one child element whose
// querySelector answers every selector with a stable element (so a notice built from markup can be
// found and updated), and (2) querySelector('[attr="value"]') on any element finds an element
// while that element's markup carries the attribute (so a notice's buttons can be tapped).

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

/**
 * @param {Object} [opts]
 * @param {(el: object, id: string) => void} [opts.onId] - told when the page gives an element an id
 * @param {(el: object) => void} [opts.onRemove]
 * @param {boolean} [opts.container] - a createElement() product: markup written into it becomes a child
 * @param {boolean} [opts.parsed] - that child: querySelector always answers
 */
export function makeElement(opts = {}) {
    const listeners = {};
    const found = new Map();
    let id = '';
    let html = '';
    const el = {
        style: {}, dataset: {}, classList: classList(), children: [],
        textContent: '', value: '', checked: false, disabled: false, title: '', src: '', href: '',
        scrollTop: 0, offsetTop: 0, offsetHeight: 0, clientHeight: 0, scrollHeight: 0,
        firstChild: null, firstElementChild: null, parentNode: null, outerHTML: '',
        get id() { return id; },
        set id(v) { id = String(v); opts.onId?.(el, id); },
        get innerHTML() { return html; },
        set innerHTML(v) {
            html = String(v ?? '');
            // New markup, new elements: a button found in the old markup is gone with it.
            if (!opts.parsed) found.clear();
            if (opts.container) {
                el.firstElementChild = el.firstChild = html
                    ? makeElement({ onId: opts.onId, onRemove: opts.onRemove, parsed: true, markup: html })
                    : null;
            }
        },
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(f => f !== fn); },
        /** Runs this element's listeners for `type`, as a real event on it would (disabled or not). */
        dispatch(type, extra = {}) {
            const ev = { type, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...extra };
            for (const fn of [...(listeners[type] || [])]) fn(ev);
        },
        /** A user's tap: does nothing on a disabled control. */
        click() { if (!el.disabled) el.dispatch('click'); },
        querySelector(sel) {
            if (!opts.parsed) {
                // An attribute selector finds an element when this element's markup carries
                // that attribute (a button in a notice the page just wrote, say).
                const m = /^\[([\w-]+)="([^"]*)"\]$/.exec(sel);
                if (!m || !html.includes(`${m[1]}="${m[2]}"`)) return null;
            }
            if (!found.has(sel)) found.set(sel, makeElement({ onId: opts.onId, onRemove: opts.onRemove }));
            return found.get(sel);
        },
        querySelectorAll() { return []; },
        appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
        insertBefore(c) { el.children.unshift(c); c.parentNode = el; el.firstChild = el.firstElementChild = c; return c; },
        insertAdjacentHTML() {},
        setAttribute(k, v) { el[k] = v; },
        getAttribute(k) { return el[k] ?? null; },
        removeAttribute(k) { delete el[k]; },
        remove() {
            const p = el.parentNode;
            if (p) { p.children = p.children.filter(c => c !== el); p.firstChild = p.firstElementChild = p.children[0] || null; }
            el.parentNode = null;
            opts.onRemove?.(el);
        },
        closest() { return null; },
        contains() { return false; },
        focus() {}, blur() {}, scrollTo() {}, scrollIntoView() {},
        getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
    if (opts.markup) el.outerHTML = opts.markup;
    return el;
}

/**
 * installBrowseEnv, plus a document whose getElementById always finds an element, except ids
 * declared absent: those are found only once the page gives an element that id (and until it
 * removes that element).
 * @returns {{ store: Map, el: (id: string) => object|null, absent: (...ids: string[]) => void, toasts: Array<[string, string]> }}
 */
export function installPermissiveDom(settings = {}) {
    const env = installBrowseEnv(settings);
    const els = new Map();
    const absentIds = new Set();
    const hooks = {
        onId: (node, id) => { if (id) els.set(id, node); },
        onRemove: (node) => { if (node.id && els.get(node.id) === node) els.delete(node.id); },
    };
    const el = (id) => {
        if (!els.has(id)) {
            if (absentIds.has(id)) return null;
            makeElement(hooks).id = id;
        }
        return els.get(id);
    };
    document.getElementById = el;
    document.createElement = () => makeElement({ ...hooks, container: true });
    document.body = makeElement(hooks);
    globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    globalThis.CSS = { escape: (s) => String(s).replace(/"/g, '\\"') };
    globalThis.onElement = (id, event, handler) => { el(id)?.addEventListener(event, handler); return true; };
    const toasts = [];
    globalThis.showToast = (message, type = 'info') => { toasts.push([type, String(message)]); };
    return { store: env.store, el, absent: (...ids) => ids.forEach(i => absentIds.add(i)), toasts };
}
