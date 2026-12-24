// The saved-search menu in headless Chrome, opened from a BrowseView the way the sheet's Saved row does.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage } from './helpers/chrome.mjs';

const missing = chromeMissing() || false; // a reason string skips the browser tests

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/modules/providers/saved-searches.css">
<link rel="stylesheet" href="/modules/providers/filter-sheet/filter-sheet.css">
<style>.hidden { display: none }</style></head><body>
<div id="toastContainer"></div>
<button id="anchor">Saved</button>
<script type="module">
window.toasts = [];
window.showToast = (m) => toasts.push(m);
const store = new Map();
window.getSetting = (k) => store.get(k);
window.setSetting = (k, v) => store.set(k, v);
const { BrowseView } = await import('/modules/providers/browse-view.js');
class Stub extends BrowseView {
    state = { q: 'elf' };
    get supportsFilterSheet() { return true; }
    getFilterState() { return { ...this.state }; }
    applyFilterState(s) { this.state = { ...s }; return []; }
    getSheetSpec() { return { sections: [], reduce: s => s, normalize: s => ({ q: s?.q || '' }), chips: () => [], defaultLine: '' }; }
}
window.view = new Stub({ id: 'stub', name: 'Stub' });
window.ready = true;
</script></body></html>`;

let chrome;

before(async () => {
    if (missing) return;
    chrome = await startChrome({ '/menu.html': PAGE });
});

after(async () => {
    await chrome?.close();
});

test('Escape that an IME takes to cancel composing leaves the name box and its text; a plain Escape closes the menu', { skip: missing }, async () => {
    const page = await newPage(chrome, { width: 1200, height: 800 });
    await page.goto(chrome.url('/menu.html'));
    await page.waitForFunction('window.ready');
    await page.evaluate(() => view._openSaveNew(document.getElementById('anchor')));
    await page.keyboard.type('my elves');
    const ime = await page.evaluate(() => {
        const box = document.activeElement;
        const open = () => !!document.getElementById('stubSavedMenu');
        const press = (init) => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
        press({ isComposing: true });
        const afterComposing = open();
        press({ keyCode: 229 });
        return { box: box.className, afterComposing, afterKey229: open(), value: box.value };
    });
    assert.deepEqual(ime, { box: 'fs-menu-input', afterComposing: true, afterKey229: true, value: 'my elves' });
    await page.keyboard.press('Escape');
    assert.equal(await page.$('#stubSavedMenu'), null);
    assert.deepEqual(page.errors, []);
});

test('closing the saved-search menu gives focus back to what opened it (audit M7)', { skip: missing }, async () => {
    const page = await newPage(chrome, { width: 1200, height: 800 });
    await page.goto(chrome.url('/menu.html'));
    await page.waitForFunction('window.ready');
    await page.focus('#anchor');
    await page.evaluate(() => view._openSaveNew(document.getElementById('anchor')));
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'fs-menu-input');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => !!document.getElementById('stubSavedMenu')), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'anchor');
});
