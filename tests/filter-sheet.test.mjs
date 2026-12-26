import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAction, reduceUi, keepsNode, sameBoxValue, keyAction, rowAnchor, keepRow, FilterSheet } from '../modules/providers/filter-sheet/filter-sheet.js';

const el = (dataset, extra = {}) => ({ dataset, value: '', checked: false, ...extra });

const CASES = [
    ['orWith a group', el({ fsAction: 'tag', op: 'orWith', tag: 'elf', targetGroup: '0' }),
        { type: 'tag', op: 'orWith', tag: 'elf', target: { group: 0 } }],
    ['set from a select', el({ fsAction: 'set', key: 'sort' }, { value: 'name' }), { type: 'set', key: 'sort', value: 'name' }],
    ['set from a button (data-value wins)', el({ fsAction: 'set', key: 'mode', value: 'semantic' }),
        { type: 'set', key: 'mode', value: 'semantic' }],
    ['set clearing to empty', el({ fsAction: 'set', key: 'q', value: '' }, { value: 'x' }), { type: 'set', key: 'q', value: '' }],
    ['toggle', el({ fsAction: 'toggle', key: 'excludeForks' }), { type: 'toggle', key: 'excludeForks' }],
    ['toggle with a value', el({ fsAction: 'toggle', key: 'kinds', value: 'lorebook' }),
        { type: 'toggle', key: 'kinds', value: 'lorebook' }],
    ['tag plus', el({ fsAction: 'tag', op: 'plus', tag: 'elf' }), { type: 'tag', op: 'plus', tag: 'elf' }],
    ['tag minus', el({ fsAction: 'tag', op: 'minus', tag: 'elf' }), { type: 'tag', op: 'minus', tag: 'elf' }],
    ['tag or', el({ fsAction: 'tag', op: 'or', tag: 'elf' }), { type: 'tag', op: 'or', tag: 'elf' }],
    ['tag orWith a tag', el({ fsAction: 'tag', op: 'orWith', tag: 'elf', targetTag: 'orc' }),
        { type: 'tag', op: 'orWith', tag: 'elf', target: { tag: 'orc' } }],
    ['tag ungroup', el({ fsAction: 'tag', op: 'ungroup', tag: 'elf' }), { type: 'tag', op: 'ungroup', tag: 'elf' }],
    ['tag dropGroup', el({ fsAction: 'tag', op: 'dropGroup', targetGroup: '1' }), { type: 'tag', op: 'dropGroup', target: { group: 1 } }],
    ['author toggle', el({ fsAction: 'author', op: 'toggle', id: 'chub/bob' }), { type: 'author', op: 'toggle', id: 'chub/bob' }],
    ['author mode', el({ fsAction: 'author', op: 'mode', value: 'exclude' }), { type: 'author', op: 'mode', value: 'exclude' }],
    ['source toggle', el({ fsAction: 'source', op: 'toggle', key: 'sources', value: 'chub' }),
        { type: 'source', op: 'toggle', key: 'sources', value: 'chub' }],
    ['source mode', el({ fsAction: 'source', op: 'mode', key: 'sources', value: 'out' }),
        { type: 'source', op: 'mode', key: 'sources', value: 'out' }],
    ['date', el({ fsAction: 'date', key: 'created', part: 'from' }, { value: '2026-01-01' }),
        { type: 'date', key: 'created', part: 'from', value: '2026-01-01' }],
    ['more', el({ fsAction: 'more', key: 'tags' }), { type: 'more', key: 'tags' }],
    ['set from a number box', el({ fsAction: 'set', key: 'minTokens', fsNumber: '1' }, { value: '1500' }),
        { type: 'set', key: 'minTokens', value: 1500 }],
    ['set from an emptied number box', el({ fsAction: 'set', key: 'minTokens', fsNumber: '1' }, { value: '' }),
        { type: 'set', key: 'minTokens', value: null }],
    ['set from a number box holding no number', el({ fsAction: 'set', key: 'maxTokens', fsNumber: '1' }, { value: 'e' }),
        { type: 'set', key: 'maxTokens', value: null }],
    ['lookup', el({ fsAction: 'lookup', key: 'tags', fsEnter: 'tags' }, { value: 'el' }), { type: 'lookup', key: 'tags', value: 'el' }],
    ['uiToggle', el({ fsAction: 'uiToggle', key: 'sources' }), { type: 'uiToggle', key: 'sources' }],
    ['savedRun', el({ fsAction: 'savedRun', name: 'Mine' }), { type: 'savedRun', name: 'Mine' }],
    ['savedNew', el({ fsAction: 'savedNew' }), { type: 'savedNew' }],
    ['savedMenu', el({ fsAction: 'savedMenu', name: 'Mine' }), { type: 'savedMenu', name: 'Mine' }],
];

for (const [name, input, expected] of CASES) {
    test(`parseAction: ${name}`, () => assert.deepEqual(parseAction(input), expected));
}

test('parseAction: an element without an action gives null', () => {
    assert.equal(parseAction(el({})), null);
});

/** Freezes all the way down, so a write to the input throws. */
const frozen = (o) => { Object.values(o).forEach(v => v && typeof v === 'object' && frozen(v)); return Object.freeze(o); };

test('reduceUi: uiToggle flips _ui.open[key], creating what is missing', () => {
    const start = frozen({ q: 'a' });
    const opened = reduceUi(start, { type: 'uiToggle', key: 'sources' });
    assert.deepEqual(opened, { q: 'a', _ui: { open: { sources: true } } });
    assert.deepEqual(reduceUi(frozen(opened), { type: 'uiToggle', key: 'sources' })._ui.open, { sources: false });
});

test('reduceUi: lookup stores the typed text and keeps the rest of _ui', () => {
    const start = frozen({ _ui: { orOpen: 'elf', text: { authors: 'bo' } } });
    assert.deepEqual(reduceUi(start, { type: 'lookup', key: 'tags', value: 'el' })._ui,
        { orOpen: 'elf', text: { authors: 'bo', tags: 'el' }, page: { tags: 0 } });
});

test('reduceUi: source mode stores _ui.mode[key]', () => {
    const start = frozen({ sources: ['chub'], _ui: { mode: { rows: 'x' } } });
    const next = reduceUi(start, { type: 'source', op: 'mode', key: 'sources', value: 'out' });
    assert.deepEqual(next, { sources: ['chub'], _ui: { mode: { rows: 'x', sources: 'out' } } });
});

test('reduceUi: null for actions that change the filters', () => {
    for (const action of [
        { type: 'source', op: 'toggle', key: 'sources', value: 'chub' },
        { type: 'author', op: 'mode', value: 'exclude' },
        { type: 'set', key: 'q', value: 'a' },
        { type: 'toggle', key: 'nsfw' },
        { type: 'enter', key: 'tags', value: 'elf' },
    ]) assert.equal(reduceUi({}, action), null);
});

test('keepsNode: focused text, date and number inputs and selects stay in the document, other controls are re-made', () => {
    assert.equal(keepsNode({ tagName: 'INPUT', type: 'text' }), true);
    assert.equal(keepsNode({ tagName: 'INPUT', type: 'date' }), true);
    assert.equal(keepsNode({ tagName: 'INPUT', type: 'number' }), true);
    assert.equal(keepsNode({ tagName: 'SELECT', type: 'select-one' }), true, 'its picker may be open');
    assert.equal(keepsNode({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(keepsNode({ tagName: 'BUTTON', type: 'button' }), false);
    assert.equal(keepsNode(null), false);
});

test('sameBoxValue: a number box mid-typing is left as typed, other changes are written', () => {
    const box = (type, value) => ({ tagName: 'INPUT', type, value });
    assert.equal(sameBoxValue(box('number', '007'), box('number', '7')), true);
    assert.equal(sameBoxValue(box('number', '1.'), box('number', '1')), true);
    assert.equal(sameBoxValue(box('number', ''), box('number', '')), true);
    assert.equal(sameBoxValue(box('number', '300'), box('number', '')), false);
    assert.equal(sameBoxValue(box('number', '12'), box('number', '120')), false);
    assert.equal(sameBoxValue(box('text', 'a '), box('text', 'a')), false);
});

test('keyAction: Enter in a tag box is an enter, in the search box a submit, elsewhere nothing', () => {
    const key = (k, dataset, extra = {}) => keyAction({ key: k, isComposing: false, target: el(dataset, { value: 'elf' }), ...extra });
    assert.deepEqual(key('Enter', { fsAction: 'lookup', key: 'tags', fsEnter: 'tags' }), { type: 'enter', key: 'tags', value: 'elf' });
    assert.deepEqual(key('Enter', { fsAction: 'set', key: 'q', fsSubmit: '1' }), { type: 'submit' });
    assert.equal(key('Enter', { fsAction: 'set', key: 'q', fsSubmit: '1' }, { isComposing: true }), null, 'mid-composition');
    assert.equal(key('a', { fsAction: 'set', key: 'q', fsSubmit: '1' }), null);
    assert.equal(key('Enter', { fsAction: 'set', key: 'minTokens', fsNumber: '1' }), null);
});

/** A sheet that is open as far as close() is concerned, without a DOM. */
function openSheet(opts) {
    const sheet = new FilterSheet({ getState: () => ({ q: '' }), reduce: (s, a) => (a.type === 'set' ? { ...s, [a.key]: a.value } : s), ...opts });
    const node = () => ({ classList: { add() {}, remove() {} }, contains: () => false, remove() {} });
    sheet._els = { overlay: node(), sheet: node(), body: node(), show: node() };
    sheet._start = { q: '' };
    sheet._state = { q: '', _ui: {} };
    sheet.refresh = () => {};
    return sheet;
}

test('submit closes the sheet and runs the search typed into it', () => {
    globalThis.document ??= {};
    globalThis.document.removeEventListener ??= () => {};
    const commits = [];
    const sheet = openSheet({ onCommit: (s) => commits.push(s) });
    sheet._dispatch({ type: 'set', key: 'q', value: 'elf' });
    sheet._dispatch(keyAction({ key: 'Enter', isComposing: false, target: el({ fsAction: 'set', key: 'q', fsSubmit: '1' }, { value: 'elf' }) }));
    assert.equal(sheet.isOpen(), false);
    assert.deepEqual(commits, [{ q: 'elf' }]);
});

test('Reset tells the source that each lookup box with text is empty now, so its rows go back to the most-used list', () => {
    const lookups = [];
    const sheet = openSheet({ onLookup: (key, text) => lookups.push([key, text]), onReset: () => ({ q: '' }) });
    sheet._dispatch({ type: 'lookup', key: 'tags', value: 'elf' });
    sheet._dispatch({ type: 'lookup', key: 'authors', value: '' });
    sheet._dispatch({ type: 'lookup', key: 'fandoms', value: 'zel' });
    lookups.length = 0;
    sheet._reset();
    assert.deepEqual(lookups, [['tags', ''], ['fandoms', '']], 'only the boxes that had text');
    assert.deepEqual(sheet._state._ui, {});
    sheet._reset();
    assert.deepEqual(lookups, [['tags', ''], ['fandoms', '']], 'a second Reset has nothing to clear');
});

/** Just enough of a DOM for open(): elements keep their children and listeners, focus is recorded. */
function fakeDom() {
    const doc = { activeElement: null };
    const make = (tag) => {
        const el = {
            tagName: tag.toUpperCase(), children: [], childNodes: [], listeners: {}, dataset: {}, style: {}, attrs: {},
            className: '', textContent: '', innerHTML: '', scrollTop: 0, offsetHeight: 0,
            classList: { add() {}, remove() {}, contains: () => false },
            appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
            setAttribute(k, v) { this.attrs[k] = v; },
            getAttribute(k) { return this.attrs[k] ?? null; },
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
            removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); },
            compareDocumentPosition: () => 4, // whatever is asked about comes later in the document
            contains(x) { return x === this || this.children.some(c => c.contains(x)); },
            querySelector() {
                for (const c of this.children) {
                    if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(c.tagName)) return c;
                    const inner = c.querySelector();
                    if (inner) return inner;
                }
                return null;
            },
            querySelectorAll: () => [],
            replaceChildren(...nodes) { this.children = nodes; },
            remove() {},
            focus() { doc.activeElement = this; },
            blur() { if (doc.activeElement === this) doc.activeElement = doc.body; },
            fire(type, e) { for (const fn of [...(this.listeners[type] || [])]) fn(e); },
        };
        return el;
    };
    const docListeners = {};
    Object.assign(doc, {
        createElement: make, getElementById: () => null, querySelectorAll: () => doc.openOverlays || [],
        documentElement: make('html'), body: make('body'),
        listeners: docListeners,
        addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
        removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter(f => f !== fn); },
        fire(type, e) { for (const fn of [...(docListeners[type] || [])]) fn(e); },
    });
    return doc;
}

/** Runs `fn` with the fake DOM in place of the real globals. */
async function withFakeDom(fn) {
    const saved = { document: globalThis.document, raf: globalThis.requestAnimationFrame, gcs: globalThis.getComputedStyle, Node: globalThis.Node };
    const doc = fakeDom();
    globalThis.document = doc;
    globalThis.requestAnimationFrame = () => {};
    globalThis.getComputedStyle = (el) => ({ zIndex: el.style.zIndex ?? '' });
    globalThis.Node ??= { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 };
    try {
        await fn(doc);
    } finally {
        globalThis.document = saved.document;
        globalThis.requestAnimationFrame = saved.raf;
        globalThis.getComputedStyle = saved.gcs;
        globalThis.Node = saved.Node;
    }
}

function openFakeSheet(doc, commits) {
    const sheet = new FilterSheet({
        id: 'testSheet', sections: [], getState: () => ({ q: '' }),
        reduce: (s, a) => (a.type === 'set' ? { ...s, [a.key]: a.value } : s),
        onCommit: (s) => commits.push(s),
    });
    sheet.open();
    const overlay = doc.body.children.at(-1);
    return { sheet, overlay, panel: overlay.children[1] };
}

const escape = (extra = {}) => ({ key: 'Escape', stopPropagation() {}, ...extra });

test('the wide panel can hold focus itself, and takes it when a re-render removes the focused control', async () => {
    await withFakeDom((doc) => {
        const { sheet, panel } = openFakeSheet(doc, []);
        assert.equal(panel.attrs.tabindex, '-1', 'a click on blank space in the panel focuses the panel');
        const body = panel.children.find(c => c.className === 'fs-body');
        // a chosen chip's ✕ has focus; the re-render that removes the chip has no twin for it
        const chipX = doc.createElement('button');
        chipX.dataset.fsAction = 'tag';
        body.appendChild(chipX);
        chipX.focus();
        sheet.refresh();
        assert.equal(doc.activeElement, panel, 'focus stays in the panel, not on the page body');
    });
});

test('Escape closes the panel with commit wherever focus is, and stops listening once it is closed', async () => {
    await withFakeDom((doc) => {
        const commits = [];
        const { sheet } = openFakeSheet(doc, commits);
        sheet._dispatch({ type: 'set', key: 'q', value: 'elf' });
        doc.activeElement = doc.body; // focus dropped out of the panel
        doc.fire('keydown', escape({ target: doc.body }));
        assert.equal(sheet.isOpen(), false);
        assert.deepEqual(commits, [{ q: 'elf' }]);
        assert.equal((doc.listeners.keydown || []).length, 0, 'the document listener is removed on close');
    });
});

test('Escape on the page leaves the panel open while another overlay sits above it', async () => {
    await withFakeDom((doc) => {
        const commits = [];
        const { sheet, overlay } = openFakeSheet(doc, commits);
        const menu = doc.createElement('div');
        menu.className = 'fs-menu-overlay';
        menu.style.zIndex = '1201';
        doc.openOverlays = [overlay, menu]; // the saved-search menu, opened over the panel
        doc.fire('keydown', escape({ target: doc.body }));
        assert.equal(sheet.isOpen(), true);
        doc.openOverlays = [overlay];
        doc.fire('keydown', escape({ target: doc.body }));
        assert.equal(sheet.isOpen(), false);
    });
});

test('the wide panel takes focus when it opens, and Escape closes it with commit', async () => {
    const saved = { document: globalThis.document, raf: globalThis.requestAnimationFrame };
    const doc = fakeDom();
    globalThis.document = doc;
    globalThis.requestAnimationFrame = () => {};
    try {
        const commits = [];
        let state = { q: '' };
        const sheet = new FilterSheet({
            id: 'testSheet', sections: [], getState: () => state,
            reduce: (s, a) => (a.type === 'set' ? { ...s, [a.key]: a.value } : s),
            onCommit: (s) => commits.push(s),
        });
        sheet.open();
        const overlay = doc.body.children[0];
        const panel = overlay.children[1];
        assert.equal(panel.className, 'fs-panel');
        // the panel itself, not its first button (Reset), so Tab starts at the top (audit M7)
        assert.equal(doc.activeElement, panel);

        sheet._dispatch({ type: 'set', key: 'q', value: 'elf' });
        let stopped = false;
        overlay.fire('keydown', { key: 'Escape', stopPropagation: () => { stopped = true; } });
        assert.equal(sheet.isOpen(), false);
        assert.equal(stopped, true, 'nothing under the panel hears the same Escape');
        assert.deepEqual(commits, [{ q: 'elf' }]);
    } finally {
        globalThis.document = saved.document;
        globalThis.requestAnimationFrame = saved.raf;
    }
});

test('Escape during IME composition does not close the sheet, in the panel or on the page', async () => {
    await withFakeDom((doc) => {
        const { sheet, overlay } = openFakeSheet(doc, []);
        const composing = [{ isComposing: true }, { isComposing: false, keyCode: 229 }];
        for (const extra of composing) {
            overlay.fire('keydown', escape(extra));
            doc.fire('keydown', escape({ target: doc.body, ...extra }));
            assert.equal(sheet.isOpen(), true, JSON.stringify(extra));
        }
        overlay.fire('keydown', escape({ isComposing: false, keyCode: 27 }));
        assert.equal(sheet.isOpen(), false);
    });
});

// ── a tapped list row stays under the finger ──
// Rows sit directly in .fs-rows. A fake row knows its first control and where it is on screen.
function fakeRow(dataset, top, { isControl = false, inside = '.fs-rows > *' } = {}) {
    const row = { top, dataset: isControl ? dataset : {}, getBoundingClientRect() { return { top: this.top }; } };
    const control = isControl ? row : { dataset };
    row.matches = (sel) => isControl && sel === '[data-fs-action]';
    row.querySelector = (sel) => (sel === '[data-fs-action]' && !isControl ? control : null);
    control.closest = (sel) => (sel.split(', ').includes(inside) ? row : null);
    if (isControl) row.closest = control.closest;
    return { row, control };
}
const fakeBody = (rows, scrollTop = 100) => ({ scrollTop, querySelectorAll: (sel) => (sel.split(', ').includes('.fs-rows > *') ? rows : []) });

test('rowAnchor: a control in a list row gives that row, known by its first control, and where it sits', () => {
    const { control } = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf' }, 406);
    assert.deepEqual(rowAnchor(control), { key: JSON.stringify({ fsAction: 'tag', op: 'plus', tag: 'elf' }), top: 406 });
});

test('rowAnchor: a row that is itself the control (a fandom row) is its own key', () => {
    const { control } = fakeRow({ fsAction: 'toggle', key: 'fandoms', value: 'naruto' }, 300, { isControl: true });
    assert.deepEqual(rowAnchor(control), { key: JSON.stringify({ fsAction: 'toggle', key: 'fandoms', value: 'naruto' }), top: 300 });
});

test('rowAnchor: null for a control outside any list (a chip, a box) and for nothing', () => {
    const chip = { dataset: { fsAction: 'tag', op: 'plus', tag: 'elf' }, closest: () => null };
    assert.equal(rowAnchor(chip), null);
    assert.equal(rowAnchor(null), null);
});

test('keepRow: when a chip above pushed the row down 40px, scrolls 40px so it is back under the finger', () => {
    const { control } = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf' }, 406);
    const anchor = rowAnchor(control);
    const moved = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf' }, 446).row;
    const other = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'orc' }, 520).row;
    const body = fakeBody([other, moved], 100);
    keepRow(body, anchor);
    assert.equal(body.scrollTop, 140);
});

test('keepRow: the row moved up (a chip removed): scrolls back up by as much', () => {
    const anchor = rowAnchor(fakeRow({ fsAction: 'author', op: 'toggle', id: 'chub/bob' }, 379).control);
    const body = fakeBody([fakeRow({ fsAction: 'author', op: 'toggle', id: 'chub/bob' }, 341).row], 200);
    keepRow(body, anchor);
    assert.equal(body.scrollTop, 162);
});

test('a tag chip is known by its tag, not its next action: picking it changes what a tap does, and it still stays put', () => {
    const before = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf', orPend: '', twin: 'tag:elf' }, 406, { isControl: true, inside: '.fs-chip-grid > *' }).control;
    const anchor = rowAnchor(before);
    assert.deepEqual(anchor, { key: 'tag:elf', top: 406 });
    const after = fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf', twin: 'tag:elf' }, 446, { isControl: true, inside: '.fs-chip-grid > *' }).row;
    const body = fakeBody([after], 100);
    keepRow(body, anchor);
    assert.equal(body.scrollTop, 140);
});

test('keepRow: leaves the scroll alone when the row is gone or there is no anchor', () => {
    const anchor = rowAnchor(fakeRow({ fsAction: 'tag', op: 'plus', tag: 'elf' }, 406).control);
    const body = fakeBody([fakeRow({ fsAction: 'tag', op: 'plus', tag: 'orc' }, 446).row], 100);
    keepRow(body, anchor);
    keepRow(body, null);
    assert.equal(body.scrollTop, 100);
});
