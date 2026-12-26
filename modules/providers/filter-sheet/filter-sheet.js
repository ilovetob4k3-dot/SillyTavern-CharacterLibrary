// Controller for the shared filter sheet: a bottom sheet on phones, a right-hand panel on wider screens.
// Markup comes from sheet-sections.js; each source supplies the state logic. No DOM access until open().

import { renderSections } from './sheet-sections.js';
import { sameState } from './sheet-model.js';

const CLOSE_MS = 300;
const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
// What can be open over the sheet: CL's modals and sheets, the saved-search menu, another source's panel
const OVERLAYS = '.cl-modal.visible, .modal-glass:not(.hidden), .confirm-modal:not(.hidden), .cl-confirm-overlay:not(.hidden), '
    + '.mobile-sheet-overlay:not(.hidden), .fs-menu-overlay, .fs-panel-overlay:not(.hidden)';

/** The action a `data-fs-*` control stands for, or null. */
export function parseAction(el) {
    const d = el.dataset;
    const type = d.fsAction;
    switch (type) {
        case 'set': {
            if (d.fsNumber === undefined) return { type, key: d.key, value: d.value ?? el.value };
            // a number box: empty, or anything not a number, is null
            const n = String(el.value ?? '').trim() === '' ? NaN : Number(el.value);
            return { type, key: d.key, value: Number.isFinite(n) ? n : null };
        }
        case 'toggle': return { type, key: d.key, ...(d.value !== undefined && { value: d.value }) };
        case 'tag': return {
            type, op: d.op,
            ...(d.tag !== undefined && { tag: d.tag }),
            ...(d.orPend !== undefined && { pendOr: true }),
            ...(d.targetGroup !== undefined && { target: { group: Number(d.targetGroup) } }),
            ...(d.targetTag !== undefined && { target: { tag: d.targetTag } }),
        };
        case 'author': return d.op === 'mode' ? { type, op: d.op, value: d.value } : { type, op: d.op, id: d.id };
        case 'source': return { type, op: d.op, key: d.key, value: d.value };
        case 'date': return { type, key: d.key, part: d.part, value: el.value };
        case 'lookup': return { type, key: d.key, value: el.value };
        case 'more':
        case 'uiToggle': return { type, key: d.key };
        case 'brush': return { type, value: d.value };
        case 'page': return { type, key: d.key, value: Number(d.value), ...(d.more !== undefined && { more: d.more }) };
        case 'savedRun':
        case 'savedMenu': return { type, name: d.name };
        case 'savedNew': return { type };
        default: return null;
    }
}

/**
 * What a key press in the sheet's body stands for: Enter in a box with data-fs-enter (the tag box) is
 * an 'enter' action for that key; Enter in one with data-fs-submit (the search box) closes the sheet
 * and runs the search. Null for anything else.
 */
export function keyAction({ key, isComposing, target }) {
    if (key !== 'Enter' || isComposing) return null;
    const d = target?.dataset || {};
    if (d.fsEnter) return { type: 'enter', key: d.fsEnter, value: target.value };
    if (d.fsSubmit !== undefined) return { type: 'submit' };
    return null;
}

/** Escape, but not one that an IME takes to cancel what is being composed (keyCode 229 is a key the IME has). */
export const isEscape = (e) => e.key === 'Escape' && !e.isComposing && e.keyCode !== 229;

const withUi = (state, slot, key, value) => ({
    ...state,
    _ui: { ...state._ui, [slot]: { ...state._ui?.[slot], [key]: value } },
});

/** Actions that only change what is on screen. @returns the new state, or null for any other action */
export function reduceUi(state, action) {
    const { type, op, key, value } = action;
    if (type === 'uiToggle') return withUi(state, 'open', key, !state._ui?.open?.[key]);
    // typing starts the list again from its first page
    if (type === 'lookup') return withUi(withUi(state, 'text', key, value), 'page', key, 0);
    if (type === 'brush') return { ...state, _ui: { ...state._ui, brush: value, orPending: null, orFresh: value === 'or' } };
    if (type === 'page') return withUi(state, 'page', key, Math.max(0, (state._ui?.page?.[key] ?? 0) + value));
    if (type === 'source' && op === 'mode') return withUi(state, 'mode', key, value);
    return null;
}

const saved = ({ _ui, ...state }) => state;

const zIndexOf = (el) => {
    const z = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(z) ? z : 0;
};

/** Whether nothing else that is open sits above `overlay`: a higher z-index, or the same one later in the page. */
function isTopmost(overlay) {
    const mine = zIndexOf(overlay);
    return ![...document.querySelectorAll(OVERLAYS)].some((el) => {
        if (el === overlay || el.contains(overlay) || overlay.contains(el) || el.classList.contains('fs-closing')) return false;
        const z = zIndexOf(el);
        return z > mine || (z === mine && !!(overlay.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
}

const isTextBox = (el) => el?.tagName === 'INPUT' && el.type === 'text';
const isNumberBox = (el) => el?.tagName === 'INPUT' && el.type === 'number';
const sameData = (a, b) => a.tagName === b.tagName && JSON.stringify({ ...a.dataset }) === JSON.stringify({ ...b.dataset });

/**
 * Whether a re-render has to leave this focused control where it is. Re-making a text or number box
 * drops the phone keyboard's half-typed word; re-making a date box sends typing back to its first
 * segment, and Chrome reports a change on every year digit; re-making a select while its picker is
 * open sends the pick to the old, detached element, so it is lost.
 */
export const keepsNode = (el) => (el?.tagName === 'INPUT' && ['text', 'date', 'number'].includes(el.type))
    || el?.tagName === 'SELECT';

// A tap on a list row can add a chip above the list (+ elf, a fandom, an author), which would push
// the rows down under the finger, so a quick second tap lands on the row above the one aimed at.
// Rows sit directly in a .fs-rows list; chips, boxes and headings don't. A row is known by its first
// control's data, and only rows are searched: the "+ elf" chip's ✕ carries the same data as the
// elf row's +.
// A list row, a tag chip or a pager arrow: what stays under the finger when the sheet re-renders.
const ROW = '.fs-rows > *, .fs-chip-grid > *, .fs-pager > *';
/** A control with data-twin (a tag chip, a pager arrow) is known by it, since its action changes as it is used. */
const rowKey = (row) => {
    const control = row.matches('[data-fs-action]') ? row : row.querySelector('[data-fs-action]');
    return control ? (control.dataset.twin ?? JSON.stringify({ ...control.dataset })) : null;
};

/**
 * The focused control's twin in the re-rendered markup. In a list row that is the same control in the
 * same row, not the chip above the list that carries the same data (the "+ elf" chip's ✕ and the elf
 * row's +); elsewhere, the first control with the same data.
 */
function findTwin(fresh, focused) {
    const known = focused.dataset?.twin;
    if (known) {
        const twin = [...fresh.querySelectorAll('[data-twin]')].find(el => el.dataset.twin === known);
        // an arrow that just reached the end can't take focus: hand it to the arrow beside it
        return twin?.disabled ? twin.closest('.fs-pager')?.querySelector('.fs-page:not([disabled])') ?? null : twin ?? null;
    }
    const twins = [...fresh.querySelectorAll('[data-fs-action]')].filter(el => sameData(el, focused));
    const row = focused.closest?.(ROW);
    const key = row && rowKey(row);
    const inRow = key && twins.find((el) => {
        const r = el.closest(ROW);
        return r && rowKey(r) === key;
    });
    return inRow || twins[0] || null;
}

/** The list row a tapped control is in, and where it sits on screen; null outside a list. */
export function rowAnchor(el) {
    const row = el?.closest?.(ROW);
    const key = row && rowKey(row);
    return key ? { key, top: row.getBoundingClientRect().top } : null;
}

/** After a re-render, scrolls `body` so the anchored row is back where it was on screen. */
export function keepRow(body, anchor) {
    if (!anchor) return;
    const row = [...body.querySelectorAll(ROW)].find(r => rowKey(r) === anchor.key);
    if (row) body.scrollTop += row.getBoundingClientRect().top - anchor.top;
}

/**
 * Whether a kept box already shows the new value. A number box being typed in ("007", "1.") shows
 * the number its new markup holds in another way; rewriting it would undo the typing.
 */
export function sameBoxValue(kept, twin) {
    if (kept.value === twin.value) return true;
    if (!isNumberBox(kept)) return false;
    const n = (v) => String(v ?? '').trim() === '' ? null : Number(v);
    return n(kept.value) === n(twin.value);
}

/** A kept select takes the re-render's options when they changed, its disabled state and its value. */
function syncSelect(kept, twin) {
    const value = twin.value;
    const list = (sel) => [...sel.options].map(o => `${o.value}\u0000${o.text}`).join('\u0001');
    if (list(kept) !== list(twin)) kept.replaceChildren(...twin.childNodes);
    kept.disabled = twin.disabled;
    if (kept.value !== value) kept.value = value;
}

/**
 * Swaps in new content around `kept`, which stays in the document. False when the new content has no matching place.
 */
function replaceAround(live, fresh, kept, twin) {
    const pairs = [];
    let a = kept;
    let b = twin;
    for (; a !== live && b !== fresh; a = a.parentNode, b = b.parentNode) pairs.push([a, b]);
    if (a !== live || b !== fresh || pairs.some(([x, y]) => x.tagName !== y.tagName)) return false;
    if (kept.tagName === 'SELECT') syncSelect(kept, twin);
    else if (!sameBoxValue(kept, twin)) kept.value = twin.value;
    for (const [node, match] of pairs) {
        const siblings = [...match.parentNode.childNodes];
        const at = siblings.indexOf(match);
        while (node.previousSibling) node.previousSibling.remove();
        while (node.nextSibling) node.nextSibling.remove();
        node.before(...siblings.slice(0, at));
        node.after(...siblings.slice(at + 1));
        if (node !== kept) node.className = match.className;
    }
    return true;
}

export class FilterSheet {
    /**
     * @param {object} opts
     * @param {string} opts.id DOM id of the overlay
     * @param {string} [opts.title]
     * @param {Array<{type: string}>} opts.sections see sheet-sections.js
     * @param {() => object} opts.getState
     * @param {(state: object, action: object) => object} opts.reduce
     * @param {(state: object) => object} [opts.lookups]
     * @param {(state: object) => object} [opts.normalize] used to tell whether anything changed
     * @param {(state: object) => void} opts.onCommit runs the search
     * @param {(state: object) => (string|number|Promise<string|number>)} [opts.countText] the N in "Show N results"
     * @param {(key: string, text: string) => void} [opts.onLookup]
     * @param {(key: string) => void} [opts.onMore]
     * @param {(name: string) => void} [opts.onSavedRun]
     * @param {() => void} [opts.onSavedNew]
     * @param {(name: string) => void} [opts.onSavedMenu]
     * @param {() => object|void} [opts.onReset] returns the reset state
     */
    constructor(opts) {
        this.opts = { title: 'Search & filters', normalize: s => s, lookups: () => ({}), ...opts };
        this._els = null;
        this._countToken = 0;
    }

    isOpen() {
        return !!this._els;
    }

    /** The filters as they stand in the sheet (not yet committed). */
    get state() {
        return this._state ? saved(this._state) : null;
    }

    /** Takes the source's state afresh, e.g. after a saved search ran: nothing is left to commit. */
    reload() {
        this._start = saved(this.opts.getState());
        this._state = { ...this._start, _ui: this._state?._ui };
        this.refresh();
    }

    open() {
        if (this.isOpen()) return;
        const phone = document.documentElement.classList.contains('cl-mobile');
        const els = this._build(phone);
        this._els = els;
        this._state = undefined;
        this._countKey = undefined;
        this.reload();

        const { overlay, sheet } = els;
        // Above whatever is on top, as openSheet in library-mobile.js does.
        let topZ = 0;
        document.querySelectorAll('.cl-modal.visible, .modal-glass:not(.hidden), .confirm-modal:not(.hidden), .cl-confirm-overlay:not(.hidden), .mobile-sheet-overlay:not(.hidden)').forEach(el => {
            const z = parseInt(getComputedStyle(el).zIndex, 10);
            if (el !== overlay && Number.isFinite(z) && z > topZ) topZ = z;
        });
        if (topZ >= 1200) overlay.style.zIndex = String(topZ + 1);
        overlay.classList.remove('hidden');
        // Focus goes to the sheet itself (not its first button), so the keyboard and Escape work there
        // and Tab starts at the top; Tab stays inside (see _build). Closing gives focus back to the opener.
        const opener = document.activeElement;
        els.opener = opener && opener !== document.body && !overlay.contains(opener) ? opener : null;
        sheet.focus({ preventScroll: true });
        // Escape also works once focus has left the sheet (a click on the page behind a re-render)
        document.addEventListener('keydown', els.onPageKey);
        sheet.offsetHeight; // reflow, so the slide-in animates
        requestAnimationFrame(() => { if (this._els === els) sheet.classList.add('open'); });

        if (phone) {
            // Android back closes the sheet itself, without calling any close function: CL's Back stack
            // takes .open off the sheet to slide it down and hides the overlay 300 ms later. Close on
            // the first of the two, so a second Back during the slide-out goes to the layer below.
            const slidDown = (r) => r.target === sheet && /(^|\s)open(\s|$)/.test(r.oldValue || '') && !sheet.classList.contains('open');
            els.observer = new MutationObserver((records) => {
                if (overlay.classList.contains('hidden') || records.some(slidDown)) this.close(true);
            });
            els.observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
            els.observer.observe(sheet, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
            window.pushOverlayGuard?.();
        }
    }

    close(commit = true) {
        const els = this._els;
        if (!els) return;
        this._els = null;
        this._countToken++;
        els.observer?.disconnect();
        document.removeEventListener('keydown', els.onPageKey);
        if (els.overlay.contains(document.activeElement)) {
            document.activeElement.blur();
            // back to what opened the sheet, if it is still on the page and can take focus
            const back = els.opener;
            if (back?.isConnected && back.offsetParent !== null && typeof back.focus === 'function') back.focus({ preventScroll: true });
        }
        els.sheet.classList.remove('open');
        // hidden at once, so CL's Back stack no longer counts the sheet as open; CSS keeps it drawn
        // while it slides out
        els.overlay.classList.add('fs-closing', 'hidden');
        setTimeout(() => els.overlay.remove(), CLOSE_MS);
        const { normalize, onCommit } = this.opts;
        const current = saved(this._state);
        if (commit && !sameState(this._start, current, normalize)) onCommit(current);
    }

    /** Puts the caret in the sheet's search box, when it has one. */
    focusSearch() {
        this._els?.body.querySelector('.fs-section--search input')?.focus({ preventScroll: true });
    }

    /** Re-renders the sections; `anchor` (from rowAnchor) is a list row to keep where it was on screen. */
    refresh(anchor = null) {
        if (!this._els) return;
        const { body, sheet } = this._els;
        const scroll = body.scrollTop;
        const focused = body.contains(document.activeElement) ? document.activeElement : null;
        const fresh = document.createElement('div');
        fresh.innerHTML = renderSections(this.opts.sections, this._state, this.opts.lookups(this._state));
        const twin = focused && findTwin(fresh, focused);
        const caret = isTextBox(focused) ? [focused.selectionStart, focused.selectionEnd] : null;

        if (!(twin && keepsNode(focused) && replaceAround(body, fresh, focused, twin))) {
            body.replaceChildren(...fresh.childNodes);
            if (twin) {
                twin.focus({ preventScroll: true });
                if (caret) twin.setSelectionRange(...caret);
            } else if (focused) {
                // the focused control is gone (a chip's ✕, the search clear button): focus would drop
                // to the page, out of reach of the sheet's keys
                sheet.focus({ preventScroll: true });
            }
        }
        body.scrollTop = scroll;
        keepRow(body, anchor);
        this._updateCount();
    }

    async _updateCount() {
        const { countText, normalize } = this.opts;
        if (!countText) return;
        const key = JSON.stringify(normalize(saved(this._state)));
        if (key === this._countKey) return;
        this._countKey = key;
        const token = ++this._countToken;
        const { show } = this._els;
        let n = '';
        try {
            n = String(await countText(saved(this._state)) ?? '');
        } catch (err) {
            console.warn('[FilterSheet] count failed', err);
            if (token === this._countToken) this._countKey = undefined;
        }
        if (token !== this._countToken) return;
        show.textContent = n === '0' ? 'No results'
            : n ? `Show ${n} result${n === '1' ? '' : 's'}` : 'Show results';
    }

    _build(phone) {
        const { id, title } = this.opts;
        document.getElementById(id)?.remove(); // one still sliding out
        const make = (tag, className, parent) => {
            const el = document.createElement(tag);
            el.className = className;
            parent?.appendChild(el);
            return el;
        };
        const overlay = make('div', `${phone ? 'mobile-sheet-overlay' : 'fs-panel-overlay'} hidden`);
        overlay.id = id;
        const backdrop = make('div', phone ? 'mobile-sheet-backdrop' : 'fs-backdrop', overlay);
        const sheet = make('div', phone ? 'mobile-sheet fs-sheet' : 'fs-panel', overlay);
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.setAttribute('tabindex', '-1'); // a click on blank space or a label keeps focus in the sheet
        sheet.setAttribute('aria-label', title);
        if (phone) make('div', 'mobile-sheet-handle', sheet);

        const header = make('div', 'fs-header', sheet);
        make('div', 'fs-header-title', header).textContent = title;
        const action = (className, parent, html, onClick) => {
            const el = make('button', className, parent);
            el.type = 'button';
            el.innerHTML = html;
            el.addEventListener('click', onClick);
            return el;
        };
        action('fs-reset', header, 'Reset', () => this._reset());
        action('fs-close', header, '<i class="fa-solid fa-xmark"></i>', () => this.close(true))
            .setAttribute('aria-label', 'Close');
        const body = make('div', 'fs-body', sheet);
        const show = action('fs-show', make('div', 'fs-footer', sheet), 'Show results', () => this.close(true));

        overlay._closeFn = () => this.close(true); // drag-to-dismiss
        backdrop.addEventListener('click', overlay._closeFn);
        const onEscape = (e) => {
            if (!isEscape(e)) return;
            e.stopPropagation(); // nothing under the sheet closes on the same press
            this.close(true);
        };
        overlay.addEventListener('keydown', onEscape);
        // Tab and Shift+Tab go round the sheet's own controls, never into the page behind it
        overlay.addEventListener('keydown', (e) => {
            if (e.key !== 'Tab' || e.defaultPrevented) return;
            const all = [...sheet.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null || el === document.activeElement);
            if (!all.length) { e.preventDefault(); sheet.focus({ preventScroll: true }); return; }
            const first = all[0];
            const last = all[all.length - 1];
            const at = document.activeElement;
            if (e.shiftKey && (at === first || at === sheet || !sheet.contains(at))) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (at === last || !sheet.contains(at))) { e.preventDefault(); first.focus(); }
        });
        // Focus on the page itself: only while nothing else is open above the sheet (the saved-search menu)
        const onPageKey = (e) => { if (isEscape(e) && isTopmost(overlay)) onEscape(e); };
        this._wire(body);
        document.body.appendChild(overlay);
        return { overlay, sheet, body, show, onPageKey };
    }

    _wire(body) {
        const control = (e) => e.target.closest('[data-fs-action]');
        body.addEventListener('click', (e) => {
            const el = control(e);
            if (!el || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
            if (el.getAttribute('aria-disabled') === 'true') return;
            this._dispatch(parseAction(el), rowAnchor(el));
        });
        // Text and number boxes act as you type; selects and date boxes once a value is picked.
        body.addEventListener('input', (e) => {
            const el = control(e);
            if (isTextBox(el) || isNumberBox(el)) this._dispatch(parseAction(el));
        });
        body.addEventListener('change', (e) => {
            const el = control(e);
            if (el && !isTextBox(el) && !isNumberBox(el) && (el.tagName === 'INPUT' || el.tagName === 'SELECT')) this._dispatch(parseAction(el), rowAnchor(el));
        });
        body.addEventListener('keydown', (e) => {
            const action = keyAction(e);
            if (!action) return;
            e.preventDefault();
            this._dispatch(action);
        });
    }

    _dispatch(action, anchor = null) {
        if (!action || !this._els) return;
        const { opts } = this;
        switch (action.type) {
            case 'savedRun': opts.onSavedRun?.(action.name); return;
            case 'savedNew': opts.onSavedNew?.(); return;
            case 'savedMenu': opts.onSavedMenu?.(action.name); return;
            case 'more': opts.onMore?.(action.key); return;
            case 'submit': this.close(true); return;
        }
        this._state = reduceUi(this._state, action) ?? opts.reduce(this._state, action) ?? this._state;
        if (action.type === 'tag') {
            // the “or” brush: a first tap waits for a partner; grouping uses the wait up
            const ui = this._state._ui || {};
            if (action.pendOr) this._state = { ...this._state, _ui: { ...ui, orPending: action.tag, orFresh: false } };
            else if (action.op === 'orWith') this._state = { ...this._state, _ui: { ...ui, orPending: null, orFresh: false } };
        }
        this.refresh(anchor);
        if (action.type === 'page' && action.more) opts.onMore?.(action.more);
        if (action.type === 'lookup') opts.onLookup?.(action.key, action.value);
    }

    _reset() {
        const next = this.opts.onReset?.() ?? this.opts.getState();
        // the lookup boxes empty with the rest; their source must drop the rows it found for the old text
        const typed = Object.entries(this._state?._ui?.text || {}).filter(([, text]) => text);
        this._state = { ...saved(next), _ui: {} };
        this.refresh();
        for (const [key] of typed) this.opts.onLookup?.(key, '');
    }
}
