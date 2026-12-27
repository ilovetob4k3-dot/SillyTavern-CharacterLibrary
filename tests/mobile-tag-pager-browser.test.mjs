// The older dropdown filters (Botbooru, DataCat, Pygmalion…) on a phone: their tag lists show 10 rows
// at a time with ‹ › under them, instead of a long scrolling list. Desktop is left as it was.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

// A dropdown laid out the way the sources build theirs; render() fills its list like a source does.
const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/modules/providers/browse-shared.css">
<link rel="stylesheet" href="/app/library-mobile.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none }</style></head><body>
<div class="topbar"><div class="search-area"><div class="search-box"><input id="searchInput"></div></div></div>
<div id="onlineFilterArea"><div id="onlineFilterContent">
  <div class="browse-tags-dropdown-container">
    <button id="tagsBtn">Tags</button>
    <div id="tagsDropdown" class="dropdown-menu browse-tags-dropdown">
      <div class="browse-tags-search-row"><input id="tagsSearch"></div>
      <div class="browse-tags-list" id="tagsList"></div>
    </div>
  </div>
</div></div>
<script>
window.computeMobileMode = () => true;
const row = (name) => '<div class="browse-tag-filter-item" data-tag="' + name + '"><button class="browse-tag-state-btn state-neutral"></button><span class="tag-label">' + name + '</span></div>';
window.render = (names, { titles = {} } = {}) => {
    document.getElementById('tagsList').innerHTML = names.map(n => (titles[n] ? '<div class="dropdown-section-title">' + titles[n] + '</div>' : '') + row(n)).join('');
};
window.names = (n, p = 't') => Array.from({ length: n }, (_, i) => p + i);
window.shown = () => [...document.querySelectorAll('#tagsList > *')].filter(el => el.offsetParent !== null)
    .map(el => el.classList.contains('dropdown-section-title') ? '#' + el.textContent : el.dataset.tag);
window.pager = () => {
    const p = document.querySelector('#tagsDropdown .cl-list-pager');
    if (!p || p.offsetParent === null) return null;
    const [prev, next] = p.querySelectorAll('.cl-list-page');
    return { range: p.querySelector('.cl-list-range').textContent, prev: !prev.disabled, next: !next.disabled };
};
window.step = (dir) => document.querySelector('#tagsDropdown .cl-list-page[data-dir="' + dir + '"]').click();
render(names(25));
</script>
<script src="/app/library-mobile.js"></script>
</body></html>`;

const names = (n, p = 't') => Array.from({ length: n }, (_, i) => p + i);

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/old-dropdown.html': PAGE }); });
after(async () => { await chrome?.close(); });

async function openPhone() {
    const page = await newPage(chrome, { width: 390, height: 800, mobile: true });
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    await page.goto(chrome.url('/old-dropdown.html'));
    // library-mobile's phone setup runs shortly after load and moves the dropdown to <body>
    await page.waitForFunction(() => document.getElementById('tagsDropdown')?.parentElement === document.body, { timeout: 5000 });
    await sleep(50);
    return page;
}

test('a long tag list shows its first 10 rows, with ‹ › and where you are', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(() => ({ shown: shown(), pager: pager() }));
    assert.deepEqual(r.shown, names(10));
    assert.deepEqual(r.pager, { range: '1–10 of 25', prev: false, next: true });
    assert.deepEqual(page.errors, []);
});

test('› and ‹ step through the pages; the last page is short and › stops there', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(() => {
        step(1); const two = [shown()[0], pager().range];
        step(1); const three = [shown(), pager()];
        step(1); const still = shown()[0];
        step(-1); const back = shown()[0];
        return { two, three, still, back };
    });
    assert.deepEqual(r.two, ['t10', '11–20 of 25']);
    assert.deepEqual(r.three, [['t20', 't21', 't22', 't23', 't24'], { range: '21–25 of 25', prev: true, next: false }]);
    assert.equal(r.still, 't20');
    assert.equal(r.back, 't10');
});

test('a new list (typing in the tag search) starts again from its first page; a tap that changes a row in place does not', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        step(1);
        // a source marks the tapped row in place, without re-rendering
        document.querySelector('[data-tag="t12"] .browse-tag-state-btn').className = 'browse-tag-state-btn state-include';
        await new Promise(res => setTimeout(res, 20));
        const kept = shown()[0];
        render(names(30, 'm'));
        await new Promise(res => setTimeout(res, 20));
        return { kept, fresh: [shown()[0], pager().range] };
    });
    assert.deepEqual(r, { kept: 't10', fresh: ['m0', '1–10 of 30'] });
});

test('a section title shows with the rows of its section on the page, and only then', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const list = [...names(12, 'a'), ...names(13, 'b')];
        render(list, { titles: { a0: 'Genre', b0: 'All Tags' } });
        await new Promise(res => setTimeout(res, 20));
        const one = shown();
        step(1);
        const two = shown();
        step(1);
        return { one, two, three: shown() };
    });
    assert.deepEqual(r.one, ['#Genre', ...names(10, 'a')]);
    assert.deepEqual(r.two, ['#Genre', 'a10', 'a11', '#All Tags', ...names(8, 'b')]);
    assert.deepEqual(r.three, ['#All Tags', 'b8', 'b9', 'b10', 'b11', 'b12']);
});

test('a list that loads more at its bottom (DataCat) gets its next rows when › reaches the end', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const list = document.getElementById('tagsList');
        render(names(20));
        list.dataset.clTotal = '30';
        let calls = 0;
        list.onscroll = () => { calls++; list.insertAdjacentHTML('beforeend', names(10, 'x').map(n => '<div class="browse-tag-filter-item" data-tag="' + n + '"><span class="tag-label">' + n + '</span></div>').join('')); };
        await new Promise(res => setTimeout(res, 20));
        const before = pager();
        step(1); step(1);
        await new Promise(res => setTimeout(res, 20));
        return { before, calls, shown: shown()[0], after: pager() };
    });
    assert.deepEqual(r.before, { range: '1–10 of 30', prev: false, next: true });
    assert.equal(r.calls, 1);
    assert.equal(r.shown, 'x0');
    assert.deepEqual(r.after, { range: '21–30 of 30', prev: true, next: false });
});

test('a short list has no pager, and the list no longer scrolls inside the sheet', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        render(names(7));
        await new Promise(res => setTimeout(res, 20));
        const list = document.getElementById('tagsList');
        return { shown: shown().length, pager: pager(), maxHeight: getComputedStyle(list).maxHeight };
    });
    assert.deepEqual(r, { shown: 7, pager: null, maxHeight: 'none' });
});

test('on desktop the same dropdown keeps every row and no pager', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(() => {
        document.documentElement.classList.remove('cl-mobile');
        return { shown: shown().length, pager: pager() };
    });
    assert.deepEqual(r, { shown: 25, pager: null });
});
