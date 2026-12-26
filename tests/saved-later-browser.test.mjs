// Saved for later in the page: the bookmark on every card and in the preview, the Saved for later
// screen (source tabs, sort, take out the ones already in the library, Undo), and the way in.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

const card = (k, name) => `<div class="browse-card" data-test-key="${k}"><div class="browse-card-image"><img data-src="https://img/${k}.png" src="data:,"></div>`
    + `<div class="browse-card-body"><div class="browse-card-name">${name}</div><span class="browse-card-creator-link">maker-${k}</span></div>`
    + `<div class="browse-card-footer"><span class="browse-card-stat">1</span></div></div>`;

const PAGE = (mobile) => `<!DOCTYPE html><html${mobile ? ' class="cl-mobile"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/app/library.css">
${mobile ? '<link rel="stylesheet" href="/app/library-mobile.css">' : ''}
<link rel="stylesheet" href="/modules/providers/browse-shared.css">
<link rel="stylesheet" href="/modules/providers/saved-searches.css">
<link rel="stylesheet" href="/modules/providers/filter-sheet/filter-sheet.css">
<link rel="stylesheet" href="/modules/providers/saved-later.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none !important }</style></head><body>
<div id="toastContainer" class="toast-container"></div>
<div class="filter-area online-filters" id="onlineFilterArea"><div id="providerSelectorArea"><select><option>Test</option></select></div><div id="onlineFilterContent"></div></div>
<div id="onlineView"><div id="grid" class="browse-grid">${card('a', 'Alpha')}${card('b', 'Beta')}${card('c', 'Gamma')}</div></div>
<div id="testCharModal" class="modal-overlay hidden"><div class="modal-glass browse-char-modal">
  <div class="modal-header"><div class="browse-char-header-info"><img class="browse-char-avatar" src="https://img/modal.png"><div><h2>Modal Name</h2><p class="browse-char-meta">by <a href="#">modal-maker</a></p></div></div>
  <div class="modal-controls"><button class="action-btn primary" id="importBtn">Import</button><button class="close-btn" id="closeBtn">&times;</button></div></div>
</div></div>
<script>
const settings = {};
window.getSetting = (k) => settings[k];
window.setSetting = (k, v) => { settings[k] = v; };
window.toasts = [];
window.showToast = (m, t) => toasts.push([m, t]);
window.escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
window.DATA = { a: { k: 'a', title: 'Alpha' }, b: { k: 'b', title: 'Beta', owned: true }, c: { k: 'c', title: 'Gamma' }, d: { k: 'd', title: 'Delta' } };
window.opened = [];
window.cardTaps = 0;
document.getElementById('grid').addEventListener('click', (e) => { if (e.target.closest('.browse-card')) cardTaps++; });
const view = {
    get savedCardAttr() { return 'testKey'; },
    savedPreviewFor: (cardEl) => DATA[cardEl.dataset.testKey] || null,
    savedKeyOf: (p) => p?.k,
    savedInLibrary: (p) => !!p?.owned,
    get previewModalId() { return 'testCharModal'; },
};
window.provider = { id: 'test', name: 'Test', browseView: view, openPreview: (p) => { opened.push(p.k); document.getElementById('testCharModal').classList.remove('hidden'); } };
view.provider = provider;
const other = { id: 'other', name: 'Other', browseView: { ...view, provider: null }, openPreview: () => {} };
window.ProviderRegistry = { getActiveProvider: () => provider, getProvider: (id) => ({ test: provider, other })[id] };
window.settings = settings;
window.press = (k) => document.querySelector('.browse-card[data-test-key="' + k + '"] .cl-save-later');
window.saved = () => (settings.browseSavedLater?.items || []).map(c => c.id);
</script>
<script type="module">
import { initSavedLater, offerSaveInPreview, openSavedScreen } from '/modules/providers/saved-later-ui.js';
window.offerSaveInPreview = offerSaveInPreview;
window.openSavedScreen = openSavedScreen;
initSavedLater();
window.ready = true;
</script>
</body></html>`;

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/saved.html': PAGE(false), '/saved-phone.html': PAGE(true) }); });
after(async () => { await chrome?.close(); });

async function open(phone = false) {
    const page = await newPage(chrome, phone ? { width: 390, height: 844, mobile: true } : { width: 1200, height: 800 });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.goto(chrome.url(phone ? '/saved-phone.html' : '/saved.html'));
    await page.waitForFunction('window.ready');
    await sleep(50);
    return page;
}
const tick = () => new Promise(r => setTimeout(r, 30));

test('every card gets a bookmark; a tap keeps the card (name, maker, picture and what its tap opens) without opening it', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        const before = [...document.querySelectorAll('.browse-card .cl-save-later')].map(b => b.getAttribute('aria-pressed'));
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        const item = settings.browseSavedLater.items[0];
        return { before, taps: cardTaps, pressed: press('a').getAttribute('aria-pressed'), label: press('a').getAttribute('aria-label'),
            item: [item.id, item.providerName, item.name, item.creator, item.image, item.preview.title], toast: toasts.at(-1) };
    });
    assert.deepEqual(r.before, ['false', 'false', 'false']);
    assert.equal(r.taps, 0, 'the card itself did not open');
    assert.equal(r.pressed, 'true');
    assert.equal(r.label, 'Saved for later. Tap to take it out');
    assert.deepEqual(r.item, ['test:a', 'Test', 'Alpha', 'maker-a', 'https://img/a.png', 'Alpha']);
    assert.equal(r.toast, undefined, 'no toast: the filled bookmark says it');
    assert.deepEqual(page.errors, []);
});

test('a second tap takes it out again; cards that arrive later get the bookmark and show what is kept', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        press('a').click();
        press('c').click();
        await new Promise(res => setTimeout(res, 30));
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        const after = saved();
        // the source renders its grid again (next page, new search)
        document.getElementById('grid').innerHTML += '<div class="browse-card" data-test-key="d"><div class="browse-card-footer"></div></div>';
        const g = document.getElementById('grid');
        g.innerHTML = g.innerHTML; // every card new
        await new Promise(res => setTimeout(res, 30));
        return { after, states: [...document.querySelectorAll('.browse-card')].map(c => [c.dataset.testKey, c.querySelectorAll('.cl-save-later').length, c.querySelector('.cl-save-later')?.getAttribute('aria-pressed')]) };
    });
    assert.deepEqual(r.after, ['test:c']);
    assert.deepEqual(r.states, [['a', 1, 'false'], ['b', 1, 'false'], ['c', 1, 'true'], ['d', 1, 'false']]);
});

test('the preview offers Save for later too, and the card in the grid follows it', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        document.getElementById('testCharModal').classList.remove('hidden');
        offerSaveInPreview(provider.browseView, DATA.b);
        const btn = () => document.querySelector('#testCharModal .cl-save-later-preview');
        const first = [btn().textContent.trim(), btn().nextElementSibling?.id];
        btn().click();
        await new Promise(res => setTimeout(res, 30));
        const item = settings.browseSavedLater.items[0];
        const after = [btn().textContent.trim(), btn().getAttribute('aria-pressed'), press('b').getAttribute('aria-pressed')];
        // the same preview shows another card next: the button follows
        offerSaveInPreview(provider.browseView, DATA.d);
        return { first, item: [item.id, item.name, item.creator, item.image], after, next: [btn().textContent.trim(), document.querySelectorAll('#testCharModal .cl-save-later-preview').length] };
    });
    assert.deepEqual(r.first, ['Save for later', 'importBtn']);
    assert.deepEqual(r.item, ['test:b', 'Modal Name', 'modal-maker', 'https://img/modal.png']);
    assert.deepEqual(r.after, ['Saved', 'true', 'true']);
    assert.deepEqual(r.next, ['Save for later', 1]);
});

test('the Saved for later screen: all sources and each, newest first, sorted by name on request; a tap opens the card above the screen', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        press('a').click(); await new Promise(res => setTimeout(res, 5));
        press('c').click(); await new Promise(res => setTimeout(res, 5));
        // a card kept from another source
        const items = settings.browseSavedLater.items;
        settings.browseSavedLater = { v: 1, items: [{ ...items[0], id: 'other:z', providerId: 'other', providerName: 'Other', key: 'z', name: 'Zed', savedAt: '2026-01-01T00:00:00.000Z' }, ...items] };
        openSavedScreen();
        await new Promise(res => setTimeout(res, 50));
        const screen = document.getElementById('clSavedLater');
        const names = () => [...screen.querySelectorAll('.cl-saved-card .cl-saved-name')].map(n => n.textContent);
        const tabs = [...screen.querySelectorAll('.cl-saved-tab')].map(t => [t.textContent.trim(), t.getAttribute('aria-selected')]);
        const all = names();
        screen.querySelector('.cl-saved-tab[data-provider="test"]').click();
        const one = names();
        const sort = screen.querySelector('.cl-saved-sort');
        sort.value = 'name'; sort.dispatchEvent(new Event('change', { bubbles: true }));
        const byName = names();
        screen.querySelector('.cl-saved-card .cl-saved-open').click();
        await new Promise(res => setTimeout(res, 30));
        const modalZ = Number(getComputedStyle(document.getElementById('testCharModal')).zIndex);
        const screenZ = Number(getComputedStyle(screen).zIndex);
        return { tabs, all, one, byName, opened, above: modalZ > screenZ, count: document.querySelector('.cl-saved-title').textContent };
    });
    assert.deepEqual(r.tabs, [['All · 3', 'true'], ['Other · 1', 'false'], ['Test · 2', 'false']]);
    assert.deepEqual(r.all, ['Gamma', 'Alpha', 'Zed']);
    assert.deepEqual(r.one, ['Gamma', 'Alpha']);
    assert.deepEqual(r.byName, ['Alpha', 'Gamma']);
    assert.deepEqual(r.opened, ['a']);
    assert.equal(r.above, true, 'the preview opens above the screen');
    assert.equal(r.count, 'Saved for later');
});

test('take out the ones already in your library, with Undo', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        press('a').click(); press('b').click();
        await new Promise(res => setTimeout(res, 30));
        openSavedScreen();
        await new Promise(res => setTimeout(res, 50));
        const screen = document.getElementById('clSavedLater');
        const btn = screen.querySelector('.cl-saved-owned');
        const label = btn?.textContent.trim();
        btn.click();
        await new Promise(res => setTimeout(res, 30));
        const left = saved();
        const gone = !screen.querySelector('.cl-saved-owned');
        const toast = document.querySelector('.fs-undo-toast .toast-message')?.textContent;
        document.querySelector('.fs-undo-toast .fs-undo').click();
        await new Promise(res => setTimeout(res, 30));
        return { label, left, gone, toast, back: saved().sort(), shown: screen.querySelectorAll('.cl-saved-card').length, gridB: press('b').getAttribute('aria-pressed') };
    });
    assert.equal(r.label, 'Take out the 1 already in your library');
    assert.deepEqual(r.left, ['test:a']);
    assert.equal(r.gone, true);
    assert.equal(r.toast, 'Took out 1 already in your library');
    assert.deepEqual(r.back, ['test:a', 'test:b']);
    assert.equal(r.shown, 2);
    assert.equal(r.gridB, 'true');
});

test('a bookmark on the screen takes one card out, with Undo; an empty list says how to keep cards', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        openSavedScreen();
        await new Promise(res => setTimeout(res, 50));
        const screen = document.getElementById('clSavedLater');
        screen.querySelector('.cl-saved-card .cl-save-later').click();
        await new Promise(res => setTimeout(res, 30));
        const empty = screen.querySelector('.cl-saved-empty')?.textContent.trim();
        const toast = document.querySelector('.fs-undo-toast .toast-message')?.textContent;
        document.querySelector('.fs-undo-toast .fs-undo').click();
        await new Promise(res => setTimeout(res, 30));
        return { empty, toast, back: saved(), cards: screen.querySelectorAll('.cl-saved-card').length };
    });
    assert.equal(r.empty, 'Nothing saved yet. Tap the bookmark on a card to keep it here for later.');
    assert.equal(r.toast, 'Took “Alpha” out of Saved for later');
    assert.deepEqual(r.back, ['test:a']);
    assert.equal(r.cards, 1);
});

test('when the list is full a new card is refused with a message, and nothing kept is lost', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        settings.browseSavedLater = { v: 1, items: Array.from({ length: 300 }, (_, i) => ({ id: 'test:x' + i, providerId: 'test', providerName: 'Test', key: 'x' + i, name: 'x', savedAt: '2026-01-01T00:00:00.000Z' })) };
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        return { n: saved().length, pressed: press('a').getAttribute('aria-pressed'), toast: toasts.at(-1) };
    });
    assert.deepEqual(r, { n: 300, pressed: 'false', toast: ['Saved for later is full (300). Take some out first.', 'warning'] });
});

test('the way in on a computer: a Saved for later button beside the source picker, with how many', { skip: missing }, async () => {
    const page = await open();
    const r = await page.evaluate(async () => {
        const btn = document.getElementById('savedForLaterBtn');
        const before = [btn.previousElementSibling.id, btn.textContent.trim()];
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        const after = btn.textContent.trim();
        let events = 0;
        document.addEventListener('cl-saved-later-changed', () => events++);
        press('c').click();
        await new Promise(res => setTimeout(res, 30));
        btn.click();
        await new Promise(res => setTimeout(res, 50));
        return { before, after, events, count: window.clSavedForLater.count(), open: !!document.querySelector('#clSavedLater:not(.hidden)') };
    });
    assert.deepEqual(r, { before: ['providerSelectorArea', 'Saved for later'], after: 'Saved for later · 1', events: 1, count: 2, open: true });
});

test('on a phone a card opened from the screen comes up above it, even over the phone’s own modal layer', { skip: missing }, async () => {
    const page = await open(true);
    const r = await page.evaluate(async () => {
        press('a').click();
        await new Promise(res => setTimeout(res, 30));
        openSavedScreen();
        await new Promise(res => setTimeout(res, 50));
        document.querySelector('#clSavedLater .cl-saved-open').click();
        await new Promise(res => setTimeout(res, 30));
        const z = (el) => Number(getComputedStyle(el).zIndex);
        const above = z(document.getElementById('testCharModal')) > z(document.getElementById('clSavedLater'));
        window.clSavedForLater.close();
        await new Promise(res => setTimeout(res, 30));
        return { above, after: document.getElementById('testCharModal').style.zIndex };
    });
    assert.deepEqual(r, { above: true, after: '' });
});

test('on a phone the preview keeps its bookmark in the header as an icon, where the other buttons fold away', { skip: missing }, async () => {
    const page = await open(true);
    const r = await page.evaluate(() => {
        document.getElementById('testCharModal').classList.remove('hidden');
        offerSaveInPreview(provider.browseView, DATA.a);
        const btn = document.querySelector('#testCharModal .cl-save-later-preview');
        const word = btn.querySelector('.cl-save-later-text');
        return { shown: getComputedStyle(btn).display !== 'none', word: getComputedStyle(word).display, other: getComputedStyle(document.getElementById('importBtn')).display };
    });
    assert.deepEqual(r, { shown: true, word: 'none', other: 'none' });
});

test('on a phone the screen is a sheet that the Back stack closes', { skip: missing }, async () => {
    const page = await open(true);
    const r = await page.evaluate(async () => {
        openSavedScreen();
        await new Promise(res => setTimeout(res, 50));
        const screen = document.getElementById('clSavedLater');
        const shell = [screen.className, screen.querySelector('.mobile-sheet') ? 'sheet' : 'none'];
        // CL's Back stack slides the sheet down, then hides the overlay
        screen.querySelector('.mobile-sheet').classList.remove('open');
        await new Promise(res => setTimeout(res, 30));
        return { shell, closed: !document.getElementById('clSavedLater') || document.getElementById('clSavedLater').classList.contains('hidden') };
    });
    assert.deepEqual(r.shell, ['mobile-sheet-overlay cl-saved-overlay', 'sheet']);
    assert.equal(r.closed, true);
});
