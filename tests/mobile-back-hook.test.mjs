// Back on a phone, driven through the real library-mobile.js in headless Chrome.
// The Jiuguan CL Android app owns the Back button: it calls window.clCloseTopLayer() and leaves Character
// Library only when that returns false. Older app builds ask window.clHasOpenLayer() and then step
// history back once, so the #g guard handler closes the layer. Both must see every layer the #g
// handler closes, in the same order.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false; // a reason string skips the browser tests

// Just enough of library.html for the mobile layer to set up, plus one element per layer kind.
const PAGE = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width">
<style>.hidden { display: none; }</style></head><body>
<div class="topbar"><div class="search-area"><div class="search-box">
  <input id="searchInput"><button id="clearSearchBtn" class="hidden"></button>
</div></div></div>
<div id="moreOptionsMenu" class="hidden"></div>
<div id="regOverlay" class="hidden"></div>
<div id="cdxCharModal" class="modal-overlay hidden"></div>
<input id="onlineCharSearch"><input id="onlineCreatorSearch">
<div id="mobileOnlineSearchOverlay" class="mobile-online-search-overlay hidden" aria-hidden="true">
  <div class="mobile-online-search-panel"><h3 class="mobile-online-search-title">Search</h3>
  <form class="mobile-online-search-form"><input type="search" class="mobile-online-search-input">
  <button type="button" class="mobile-online-search-clear hidden"></button></form></div>
</div>
<script>
window.__mobile = true;
window.computeMobileMode = () => window.__mobile;
window.__view = 'characters';
window.getCurrentView = () => window.__view;
window.searches = 0;
window.performSearch = () => { window.searches++; };
window.onlineSearches = [];
const browseView = {
    previewModalId: 'cdxCharModal',
    getSearchModes: () => ['character', 'creator'],
    getSearchInputId: (mode) => (mode === 'character' ? 'onlineCharSearch' : 'onlineCreatorSearch'),
    performSearch(mode, q) {
        window.onlineSearches.push([mode, q]);
        document.getElementById(this.getSearchInputId(mode)).value = q;
    },
    closePreview: () => document.getElementById('cdxCharModal').classList.add('hidden'),
};
window.ProviderRegistry = {
    getActiveProvider: () => ({ browseView }),
    getPreviewModalIds: () => ['cdxCharModal'],
    closeActivePreviewModal: () => browseView.closePreview(),
};
</script>
<script src="/app/library-mobile.js"></script>
<script>
window.registerOverlay({ id: 'regOverlay', tier: 3, close: (el) => el.classList.add('hidden') });
</script>
</body></html>`;

let chrome;
let page;

before(async () => {
    if (missing) return;
    chrome = await startChrome({ '/back.html': PAGE });
});

after(async () => {
    await chrome?.close();
});

async function freshPage() {
    page = await newPage(chrome);
    await page.goto(chrome.url('/back.html'));
    await page.waitForFunction(() => typeof window.clHasOpenLayer === 'function', { timeout: 5000 });
    await sleep(50); // let the guards pushed while setting up settle
}

/**
 * Opens a layer in the page, then presses the app's Back once.
 * @returns what the page reports: before and after the press, and whether the press navigated
 */
function pressBack(openLayer) {
    return page.evaluate(async (source) => {
        // eslint-disable-next-line no-new-func
        new Function(source)();
        await new Promise(r => setTimeout(r, 30)); // the class observers push their guards
        const hashBefore = location.hash;
        const lengthBefore = history.length;
        const reportedOpen = window.clHasOpenLayer();
        const closed = window.clCloseTopLayer();
        const navigated = location.hash !== hashBefore || history.length !== lengthBefore;
        await new Promise(r => setTimeout(r, 30));
        return {
            reportedOpen, closed, navigated,
            navigatedLater: location.hash !== hashBefore || history.length !== lengthBefore,
            openAfter: window.clHasOpenLayer(),
            closedAgain: window.clCloseTopLayer(),
        };
    }, `(${openLayer})()`);
}

const closedOnePress = (r, what) => {
    assert.equal(r.reportedOpen, true, `clHasOpenLayer sees ${what}`);
    assert.equal(r.closed, true, `clCloseTopLayer closes ${what}`);
    assert.equal(r.navigated, false, 'no history step on the press');
    assert.equal(r.navigatedLater, false, 'no history step after it either');
    assert.equal(r.openAfter, false, 'nothing is left open');
    assert.equal(r.closedAgain, false, 'a second press has nothing to close');
};

test('with nothing open, Back reports nothing and closes nothing', { skip: missing }, async () => {
    await freshPage();
    const r = await page.evaluate(() => ({ open: window.clHasOpenLayer(), closed: window.clCloseTopLayer(), hash: location.hash }));
    assert.deepEqual(r, { open: false, closed: false, hash: r.hash });
    assert.deepEqual(page.errors, []);
});

test('a registered overlay: seen and closed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => document.getElementById('regOverlay').classList.remove('hidden'));
    closedOnePress(r, 'a registered overlay');
    assert.equal(await page.$eval('#regOverlay', el => el.classList.contains('hidden')), true);
});

test('a selector entry (the More menu): seen and closed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => document.getElementById('moreOptionsMenu').classList.remove('hidden'));
    closedOnePress(r, 'the More menu');
    assert.equal(await page.$eval('#moreOptionsMenu', el => el.classList.contains('hidden')), true);
});

test('a function entry, the relocated Tags panel: seen and closed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => {
        const dd = document.createElement('div');
        dd.id = 'tagsPanel';
        dd.className = 'dropdown-menu browse-tags-dropdown';
        dd.dataset.mobileRelocated = '1';
        document.body.appendChild(dd);
    });
    closedOnePress(r, 'the relocated Tags panel');
    assert.equal(await page.$eval('#tagsPanel', el => el.classList.contains('hidden')), true);
});

test('a function entry, the characters search overlay: seen and closed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => document.querySelector('.mobile-search-overlay').classList.remove('hidden'));
    closedOnePress(r, 'the search overlay');
    assert.equal(await page.$eval('.mobile-search-overlay', el => el.classList.contains('hidden')), true);
});

test('a function entry, a source preview that is not registered (cardex): seen and closed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => document.getElementById('cdxCharModal').classList.remove('hidden'));
    closedOnePress(r, 'the cardex preview');
    assert.equal(await page.$eval('#cdxCharModal', el => el.classList.contains('hidden')), true, 'hidden, not removed');
});

test('a function entry, a dynamic dialog that is not registered: seen and removed by one press', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => {
        const d = document.createElement('div');
        d.id = 'someDialog';
        d.className = 'modal-overlay';
        document.body.appendChild(d);
    });
    closedOnePress(r, 'a dynamic dialog');
    assert.equal(await page.$('#someDialog'), null);
});

test('an active text search on the characters view: Back clears it, then has nothing left', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => { document.getElementById('searchInput').value = 'elf'; });
    closedOnePress(r, 'the active search');
    assert.deepEqual(await page.evaluate(() => [document.getElementById('searchInput').value, window.searches]), ['', 1]);
});

test('an active search on the online view: Back clears every mode that has text', { skip: missing }, async () => {
    await freshPage();
    const r = await pressBack(() => {
        window.__view = 'online';
        document.getElementById('onlineCreatorSearch').value = 'bob';
    });
    closedOnePress(r, 'the online search');
    assert.deepEqual(await page.evaluate(() => window.onlineSearches), [['creator', '']]);
});

test('the online search overlay over an active query: one press closes the overlay without a history step, the next clears the query', { skip: missing }, async () => {
    await freshPage();
    const r = await page.evaluate(async () => {
        window.__view = 'online';
        document.getElementById('onlineCharSearch').value = 'elf';
        const ov = document.getElementById('mobileOnlineSearchOverlay');
        if (!ov) return { missing: true };
        ov.classList.remove('hidden');
        await new Promise(res => setTimeout(res, 30));
        const hash = location.hash;
        const length = history.length;
        const first = window.clCloseTopLayer();
        const overlayHidden = ov.classList.contains('hidden');
        const navigated = location.hash !== hash || history.length !== length;
        const second = window.clCloseTopLayer();
        return { first, overlayHidden, navigated, second, searches: window.onlineSearches, third: window.clCloseTopLayer() };
    });
    assert.deepEqual(r, { first: true, overlayHidden: true, navigated: false, second: true, searches: [['character', '']], third: false });
});

test('two layers open: each press closes only the top one', { skip: missing }, async () => {
    await freshPage();
    const r = await page.evaluate(async () => {
        const dd = document.createElement('div');
        dd.className = 'dropdown-menu';
        dd.dataset.mobileRelocated = '1';
        document.body.appendChild(dd);
        document.getElementById('regOverlay').classList.remove('hidden');
        await new Promise(res => setTimeout(res, 30));
        const presses = [];
        for (let i = 0; i < 3; i++) {
            presses.push([window.clCloseTopLayer(),
                document.getElementById('regOverlay').classList.contains('hidden'), dd.classList.contains('hidden')]);
        }
        return presses;
    });
    assert.deepEqual(r, [[true, true, false], [true, true, true], [false, true, true]]);
});

test('the leave-page safety net sees a layer only a function entry closes', { skip: missing }, async () => {
    await freshPage();
    const r = await page.evaluate(() => {
        const fire = () => {
            const e = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(e);
            return e.defaultPrevented;
        };
        const closedState = fire();
        document.querySelector('.mobile-search-overlay').classList.remove('hidden');
        return { closedState, openState: fire() };
    });
    assert.deepEqual(r, { closedState: false, openState: true });
});

test('the #g guard handler still closes one layer per history step', { skip: missing }, async () => {
    await freshPage();
    await page.evaluate(() => {
        const dd = document.createElement('div');
        dd.id = 'tagsPanel';
        dd.className = 'dropdown-menu';
        dd.dataset.mobileRelocated = '1';
        document.body.appendChild(dd);
        window.pushOverlayGuard();
    });
    await sleep(30);
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.getElementById('tagsPanel').classList.contains('hidden'), { timeout: 2000 });
});

test('leaving mobile mode restores both globals; coming back sets them again', { skip: missing }, async () => {
    await freshPage();
    const flip = (mobile) => page.evaluate(async (m) => {
        window.__mobile = m;
        document.dispatchEvent(new Event('cl-mobile-override-changed'));
        await new Promise(r => setTimeout(r, 450));
        return [typeof window.clCloseTopLayer, typeof window.clHasOpenLayer];
    }, mobile);
    assert.deepEqual(await flip(false), ['undefined', 'undefined']);
    assert.deepEqual(await flip(true), ['function', 'function']);
    assert.deepEqual(page.errors, []);
});
