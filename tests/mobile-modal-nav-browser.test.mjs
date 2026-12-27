// The phone's bottom bar steps aside while a pop-up owns the screen, so a stray tap can't switch views
// behind it. It must do that without a body:has() rule: with one, the browser restyled the whole page
// every time a card was added to the grid, which was most of the lag while scrolling a big library.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/app/library.css">
<link rel="stylesheet" href="/app/library-mobile.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none !important }</style></head><body>
<div class="app-container">
<div class="topbar"><div class="search-area"><div class="search-box"><input id="searchInput"></div></div>
  <div class="view-toggle"><button class="view-toggle-btn active" data-view="characters">C</button></div>
</div>
<main class="gallery-content" style="height: 700px; overflow-y: auto"><div id="characterGrid" class="character-grid"></div></main>
</div>
<nav id="mobileBottomNav" class="mobile-bottom-nav">
  <button class="mobile-bottom-nav-tab active" data-view="characters" type="button"><span class="mobile-bottom-nav-label">Characters</span></button>
</nav>
<div id="charModal" class="modal-overlay hidden"></div>
<div id="importModal" class="cl-modal"></div>
<div id="confirmSaveModal" class="confirm-modal hidden"></div>
<div id="mobileOnlineSearchOverlay" class="mobile-online-search-overlay hidden" aria-hidden="true">
  <form class="mobile-online-search-form"><input type="search" class="mobile-online-search-input"></form>
</div>
<script>
window.computeMobileMode = () => true;
window.switchView = () => {};
window.ProviderRegistry = { getActiveProvider: () => null, getActiveProviderId: () => null, activeProviderHasFilterSheet: () => false,
    getActiveMobileFilterIds: () => null, getViewProviders: () => [], getPreviewModalIds: () => [] };
window.navShown = () => { const cs = getComputedStyle(document.getElementById('mobileBottomNav')); return cs.pointerEvents !== 'none' && cs.opacity !== '0'; };
window.settle = () => new Promise(r => setTimeout(r, 20));
</script>
<script src="/app/library-mobile.js"></script>
</body></html>`;

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/modal-nav.html': PAGE }); });
after(async () => { await chrome?.close(); });

async function openPhone() {
    const page = await newPage(chrome, { width: 390, height: 844, mobile: true });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.goto(chrome.url('/modal-nav.html'));
    await page.waitForFunction(() => !!document.getElementById('mobileSearchBar'), { timeout: 5000 });
    await sleep(50);
    return page;
}

test('the bottom bar steps aside while a pop-up or the online search is open, and comes back when it closes', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const out = { start: navShown() };
        const cases = [['charModal', 'hidden', false], ['importModal', 'visible', true], ['confirmSaveModal', 'hidden', false], ['mobileOnlineSearchOverlay', 'hidden', false]];
        for (const [id, cls, addToOpen] of cases) {
            const el = document.getElementById(id);
            el.classList.toggle(cls, addToOpen);
            await settle();
            const open = navShown();
            el.classList.toggle(cls, !addToOpen);
            await settle();
            out[id] = [open, navShown()];
        }
        return out;
    });
    assert.deepEqual(r, { start: true, charModal: [false, true], importModal: [false, true], confirmSaveModal: [false, true], mobileOnlineSearchOverlay: [false, true] });
    assert.deepEqual(page.errors, []);
});

test('a pop-up added to the page later hides the bottom bar too, and taking it away brings the bar back', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const m = document.createElement('div');
        m.className = 'cl-modal';
        document.body.appendChild(m);
        await settle();
        const added = navShown();
        m.classList.add('visible');
        await settle();
        const shown = navShown();
        m.remove();
        await settle();
        const removed = navShown();
        const open = document.createElement('div');
        open.className = 'modal-overlay';
        document.body.appendChild(open);
        await settle();
        const addedOpen = navShown();
        open.remove();
        await settle();
        return [added, shown, removed, addedOpen, navShown()];
    });
    assert.deepEqual(r, [true, false, true, false, true]);
});

test('no style rule makes the whole page depend on :has(), so adding cards does not restyle everything', { skip: missing }, async () => {
    const page = await openPhone();
    const found = await page.evaluate(() => {
        const out = [];
        const walk = (rules) => { for (const r of rules) { if (r.cssRules && !r.selectorText) walk(r.cssRules); else if (r.selectorText && /(^|[\s,>+~(])(html|body|:root)(\.[\w-]+|#[\w-]+)*:has\(/.test(r.selectorText)) out.push(r.selectorText); } };
        for (const sh of document.styleSheets) walk(sh.cssRules);
        return out;
    });
    assert.deepEqual(found, []);
});
