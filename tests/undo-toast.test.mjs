import { test } from 'node:test';
import assert from 'node:assert/strict';

// Just enough DOM for showUndoToast: a toast container whose children can be found by class and removed.
function fakeDocument() {
    const container = { children: [] };
    container.appendChild = (el) => { container.children.push(el); el.parentNode = container; return el; };
    container.querySelectorAll = (sel) => container.children.filter(c => sel.split(',').some(s => c.matches(s.trim())));
    const make = () => {
        const el = {
            className: '', innerHTML: '', listeners: {},
            matches(sel) { return sel.startsWith('.') && sel.slice(1).split('.').every(c => this.className.split(' ').includes(c)); },
            remove() { const i = container.children.indexOf(this); if (i >= 0) container.children.splice(i, 1); },
            querySelector() { return this.button; },
        };
        el.button = { addEventListener(type, fn) { el.listeners[type] = fn; } };
        return el;
    };
    return { container, document: { getElementById: (id) => (id === 'toastContainer' ? container : null), createElement: make } };
}

test('a new undo toast replaces the one before it, and its Undo runs the newer action', async () => {
    const { container, document } = fakeDocument();
    globalThis.document = document;
    globalThis.window ??= globalThis;
    const { showUndoToast } = await import('../modules/providers/filter-sheet/saved-menu.js');
    const ran = [];
    showUndoToast('Updated “a”', () => ran.push('update'));
    showUndoToast('Deleted “a”', () => ran.push('delete'));
    const toasts = container.children;
    assert.equal(toasts.length, 1, 'only the newest undo toast stays');
    assert.match(toasts[0].innerHTML, /Deleted/);
    toasts[0].listeners.click();
    assert.deepEqual(ran, ['delete']);
    assert.equal(container.children.length, 0);
});
