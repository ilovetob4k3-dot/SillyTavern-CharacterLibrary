// The phone's search: one slim bar at the top of the scrolling area (Characters, Chats and Online), that
// slides away while scrolling down and comes back on the way up. Nothing floats over the cards: no
// round search button, no search pill. The bottom bar's Filters and More are labelled like the tabs.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/app/library.css">
<link rel="stylesheet" href="/app/library-mobile.css">
<link rel="stylesheet" href="/modules/providers/saved-searches.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none !important }</style></head><body>
<div class="app-container">
<div class="topbar"><div class="search-area"><div class="search-box"><input id="searchInput"></div></div>
  <div class="view-toggle">
    <button class="view-toggle-btn active" data-view="characters">C</button>
    <button class="view-toggle-btn" data-view="chats">H</button>
    <button class="view-toggle-btn" data-view="online">O</button>
  </div>
  <div class="filter-area online-filters" id="onlineFilterArea"><div id="onlineFilterContent"><select id="providerSelect"><option>cardex</option></select></div></div>
</div>
<main class="gallery-content" style="height: 700px; overflow-y: auto">
  <div id="characterGrid" class="character-grid" style="height: 3000px"></div>
  <div id="chatsView" class="chats-view hidden" style="height: 3000px"></div>
  <div id="onlineView" class="online-view hidden" style="height: 3000px"></div>
</main>
</div>
<nav id="mobileBottomNav" class="mobile-bottom-nav">
  <button class="mobile-bottom-nav-tab active" data-view="characters" type="button"><i class="mobile-bottom-nav-icon"></i><span class="mobile-bottom-nav-label">Characters</span></button>
  <button class="mobile-bottom-nav-tab" data-view="chats" type="button"><i class="mobile-bottom-nav-icon"></i><span class="mobile-bottom-nav-label">Chats</span></button>
  <button class="mobile-bottom-nav-tab" data-view="online" type="button"><i class="mobile-bottom-nav-icon"></i><span class="mobile-bottom-nav-label">Online</span></button>
  <div class="mobile-bottom-nav-actions">
    <button class="mobile-bottom-nav-action" id="mobileNavFiltersBtn" type="button"><i class="mobile-bottom-nav-icon"></i><span class="mobile-bottom-nav-label">Filters</span></button>
    <button class="mobile-bottom-nav-action" id="mobileNavMoreBtn" type="button"><i class="mobile-bottom-nav-icon"></i><span class="mobile-bottom-nav-label">More</span></button>
  </div>
</nav>
<button id="mobileFab" class="mobile-fab hidden" type="button" aria-label="Primary action"><i></i></button>
<div id="mobileOnlineSearchOverlay" class="mobile-online-search-overlay hidden" aria-hidden="true">
  <h3 class="mobile-online-search-title">Search</h3>
  <div class="mobile-online-search-modes" hidden><button type="button" class="mobile-online-search-mode active" data-mode="character"></button></div>
  <form class="mobile-online-search-form"><input type="search" class="mobile-online-search-input"><button type="button" class="mobile-online-search-clear hidden"></button></form>
</div>
<script>
window.computeMobileMode = () => true;
window.calls = [];
window.switchView = (view) => {
    document.querySelectorAll('.view-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    for (const [id, v] of [['characterGrid', 'characters'], ['chatsView', 'chats'], ['onlineView', 'online']]) document.getElementById(id).classList.toggle('hidden', v !== view);
};
// a source with the filter sheet, and one without
window.SHEET = { searchBarText: () => window.barText ?? 'Search cardex', openFilterSheet: (o) => calls.push(['sheet', o]), getSearchModes: () => ['character'] };
window.OLD = { getSearchModes: () => ['character'] };
window.active = { id: 'cardexzip', name: 'cardex', browseView: SHEET, sheet: true };
window.ProviderRegistry = {
    getActiveProvider: () => active,
    getActiveProviderId: () => active.id,
    activeProviderHasFilterSheet: () => !!active.sheet,
    getActiveMobileFilterIds: () => null,
    getViewProviders: () => [],
    getPreviewModalIds: () => [],
};
window.bar = () => {
    const b = document.getElementById('mobileSearchBar');
    if (!b) return null;
    const cs = getComputedStyle(b);
    return { text: b.querySelector('.mobile-search-bar-text').textContent, parent: b.parentElement.className, prev: b.previousElementSibling?.id ?? null,
        shown: cs.display !== 'none', position: cs.position, away: b.classList.contains('mobile-search-bar--away') };
};
window.fabShown = () => { const f = document.getElementById('mobileFab'); return !!f && getComputedStyle(f).display !== 'none'; };
</script>
<script src="/app/library-mobile.js"></script>
</body></html>`;

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/search-bar.html': PAGE }); });
after(async () => { await chrome?.close(); });

async function openPhone() {
    const page = await newPage(chrome, { width: 390, height: 844, mobile: true });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.goto(chrome.url('/search-bar.html'));
    await page.waitForFunction(() => !!document.getElementById('mobileSearchBar'), { timeout: 5000 });
    await sleep(50);
    return page;
}

const view = (page, v) => page.evaluate(async (v) => { switchView(v); await new Promise(r => setTimeout(r, 30)); }, v);

test('Characters: a slim search bar sits at the top of the scrolling area, and nothing floats over the cards', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(() => ({ bar: bar(), fab: fabShown(), first: document.querySelector('.gallery-content').firstElementChild.id }));
    assert.deepEqual(r, { bar: { text: 'Search characters', parent: 'gallery-content', prev: null, shown: true, position: 'sticky', away: false }, fab: false, first: 'mobileSearchBar' });
    assert.deepEqual(page.errors, []);
});

test('the bar names each view; on Online it sits under the source picker and takes the source’s words', { skip: missing }, async () => {
    const page = await openPhone();
    await view(page, 'chats');
    const chats = await page.evaluate(() => bar());
    await view(page, 'online');
    const online = await page.evaluate(() => [bar(), fabShown()]);
    assert.equal(chats.text, 'Search chats');
    assert.equal(online[0].text, 'Search cardex');
    assert.equal(online[0].prev, 'onlineFilterArea');
    assert.equal(online[1], false);
});

test('what was typed shows in the bar: the shared box on Characters, the source’s search on Online', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const box = document.getElementById('searchInput');
        box.value = 'elf';
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(res => setTimeout(res, 20));
        const chars = bar().text;
        switchView('online');
        window.barText = 'dark knight';
        document.dispatchEvent(new CustomEvent('cl-browse-top-changed'));
        await new Promise(res => setTimeout(res, 20));
        return [chars, bar().text];
    });
    assert.deepEqual(r, ['elf', 'dark knight']);
});

test('tapping the bar searches: the search box on Characters, the Filters sheet with its search box on a sheet source, the online search on the others', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const out = {};
        let clicked = 0;
        document.getElementById('mobileSearchBtn').addEventListener('click', () => clicked++);
        document.querySelector('#mobileSearchBar .mobile-search-bar-btn').click();
        out.chars = clicked;
        switchView('online');
        await new Promise(res => setTimeout(res, 20));
        document.querySelector('#mobileSearchBar .mobile-search-bar-btn').click();
        out.sheet = calls.slice();
        window.active = { id: 'botbooru', name: 'Botbooru', browseView: OLD };
        document.dispatchEvent(new CustomEvent('cl-browse-top-changed'));
        await new Promise(res => setTimeout(res, 20));
        out.oldText = bar().text;
        document.querySelector('#mobileSearchBar .mobile-search-bar-btn').click();
        out.overlay = !document.getElementById('mobileOnlineSearchOverlay').classList.contains('hidden');
        return out;
    });
    assert.deepEqual(r, { chars: 1, sheet: [['sheet', { focus: 'search' }]], oldText: 'Search Botbooru', overlay: true });
});

test('scrolling down slides the bar away; scrolling back up brings it back', { skip: missing }, async () => {
    const page = await openPhone();
    const scroll = (y) => page.evaluate(async (y) => {
        const g = document.querySelector('.gallery-content');
        g.scrollTop = y;
        g.dispatchEvent(new Event('scroll'));
        await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        return bar().away;
    }, y);
    assert.equal(await scroll(400), true);
    assert.equal(await scroll(300), false);
    assert.equal(await scroll(600), true);
    assert.equal(await scroll(20), false, 'near the top it always shows');
});

test('the bottom bar labels Filters and More like the other tabs', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(() => ['mobileNavFiltersBtn', 'mobileNavMoreBtn'].map(id => {
        const label = document.querySelector(`#${id} .mobile-bottom-nav-label`);
        return [label.textContent, getComputedStyle(label).display !== 'none'];
    }));
    assert.deepEqual(r, [['Filters', true], ['More', true]]);
});
