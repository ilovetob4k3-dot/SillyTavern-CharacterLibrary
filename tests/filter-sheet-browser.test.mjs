// The filter sheet in headless Chrome: re-renders, focus and caret, the phone close path, and how the
// sheet looks to CL's Back stack (library-mobile.js) while it slides out.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage, sleep } from './helpers/chrome.mjs';

const missing = chromeMissing() || false; // a reason string skips the browser tests

// makeSheet() opens a sheet with a search box, a select, a number box, the tag picker and the
// author picker; `lookups` answers from window.TAGS, so a test can change them and call refresh()
// the way a source's async lookup does.
const SHEET_SCRIPT = `
import { FilterSheet } from '/modules/providers/filter-sheet/filter-sheet.js';
import { applyTagOp, tagPlace, orTargets } from '/modules/providers/filter-sheet/tag-groups.js';
const KEYS = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
window.TAGS = [{ slug: 'elf', label: 'Elf' }, { slug: 'orc', label: 'Orc' }, { slug: 'dwarf', label: 'Dwarf' }];
window.SORTS = [{ value: 'new', label: 'Newest' }, { value: 'top', label: 'Most popular' }, { value: 'old', label: 'Oldest' }];
window.commits = [];
window.lookupCalls = [];
window.makeSheet = (extra = {}) => {
    let state = { q: '', sort: 'new', tags: [], notTags: [], anyTags: [], authors: [], authorMode: 'any', minTokens: null };
    const sheet = new FilterSheet({
        id: 'tSheet',
        getState: () => state,
        reduce: (s, a) => {
            if (a.type === 'set') return { ...s, [a.key]: a.value };
            if (a.type === 'tag') return applyTagOp(s, KEYS, a).state;
            if (a.type === 'author' && a.op === 'toggle') return { ...s, authors: s.authors.includes(a.id) ? s.authors.filter(x => x !== a.id) : [...s.authors, a.id] };
            return s;
        },
        lookups: (s) => {
            const q = (s._ui?.text?.tags || '').trim().toLowerCase();
            return {
                tags: window.TAGS.filter(t => !q || t.slug.includes(q)).map(t => ({ ...t, place: tagPlace(s, KEYS, t.slug) })),
                tagLabel: (slug) => window.TAGS.find(t => t.slug === slug)?.label,
                tagTargets: (slug) => orTargets(s, KEYS, slug),
                authors: [{ id: 'chub/bob', name: 'Bob', site: 'Chub', count: 3, on: s.authors.includes('chub/bob') }],
            };
        },
        onLookup: (key, text) => window.lookupCalls.push([key, text]),
        onCommit: (s) => { window.commits.push(s); state = s; },
        ...extra,
    });
    // read live, so a test can change window.SORTS before a refresh (BrowseView keeps sections live too)
    Object.defineProperty(sheet.opts, 'sections', { get: () => [
        { type: 'search', key: 'q', placeholder: 'Search' },
        { type: 'select', key: 'sort', label: 'Sort', options: window.SORTS },
        { type: 'numbers', items: [{ key: 'minTokens', label: 'Min' }] },
        { type: 'tagPicker', ...KEYS },
        { type: 'authorPicker', key: 'authors', modeKey: 'authorMode' },
    ] });
    window.sheet = sheet;
    sheet.open();
    return true;
};
window.ready = true;
`;

const DESKTOP = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/modules/providers/filter-sheet/filter-sheet.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none }</style></head><body>
<script type="module">${SHEET_SCRIPT}</script></body></html>`;

// The phone: CL's mobile layer (its CSS and its Back stack) under the sheet.
const PHONE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/app/library-mobile.css">
<link rel="stylesheet" href="/modules/providers/filter-sheet/filter-sheet.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none }</style></head><body>
<div class="topbar"><div class="search-area"><div class="search-box"><input id="searchInput"></div></div></div>
<script>window.computeMobileMode = () => true;</script>
<script src="/app/library-mobile.js"></script>
<script type="module">${SHEET_SCRIPT}</script></body></html>`;

let chrome;

before(async () => {
    if (missing) return;
    chrome = await startChrome({ '/desktop.html': DESKTOP, '/phone.html': PHONE });
});

after(async () => {
    await chrome?.close();
});

async function openDesktop() {
    const page = await newPage(chrome, { width: 1200, height: 800 });
    await page.goto(chrome.url('/desktop.html'));
    await page.waitForFunction('window.ready');
    await page.evaluate(() => makeSheet());
    await sleep(350);
    return page;
}

async function openPhone() {
    const page = await newPage(chrome, { width: 390, height: 800, mobile: true });
    await page.goto(chrome.url('/phone.html'));
    await page.waitForFunction(() => window.ready && typeof window.clCloseTopLayer === 'function', { timeout: 5000 });
    await page.evaluate(() => makeSheet());
    await sleep(350);
    return page;
}

test('typing in the search box re-renders around the same box: value, caret and a mid-word insert survive', { skip: missing }, async () => {
    const page = await openDesktop();
    await page.click('input[data-key="q"]');
    await page.evaluate(() => { document.querySelector('input[data-key="q"]').mark = 1; });
    await page.keyboard.type('hello world');
    await page.evaluate(() => document.querySelector('input[data-key="q"]').setSelectionRange(5, 5));
    await page.keyboard.type('X');
    const r = await page.evaluate(() => {
        const box = document.querySelector('input[data-key="q"]');
        return { same: box.mark === 1, focused: document.activeElement === box, value: box.value, caret: box.selectionStart, state: sheet.state.q };
    });
    assert.deepEqual(r, { same: true, focused: true, value: 'helloX world', caret: 6, state: 'helloX world' });
    assert.deepEqual(page.errors, []);
});

test("an async refresh while a box is being typed in keeps the box, its caret and the source's new rows", { skip: missing }, async () => {
    const page = await openDesktop();
    await page.click('input[data-key="tags"]');
    await page.keyboard.type('e');
    const r = await page.evaluate(() => {
        const box = document.querySelector('input[data-key="tags"]');
        box.mark = 1;
        box.setSelectionRange(0, 0);
        window.TAGS = [...window.TAGS, { slug: 'elder', label: 'Elder' }];
        sheet.refresh(); // the lookup's answer lands
        const now = document.querySelector('input[data-key="tags"]');
        return {
            same: now.mark === 1, focused: document.activeElement === now, caret: [now.selectionStart, now.selectionEnd],
            rows: [...document.querySelectorAll('.fs-chip-grid .fs-tag-chip')].map(b => b.dataset.tag),
        };
    });
    assert.deepEqual(r, { same: true, focused: true, caret: [0, 0], rows: ['elf', 'elder'] });
});

test("a phone keyboard's word being composed survives the re-render on every keystroke, in the search and tag boxes", { skip: missing }, async () => {
    const page = await openDesktop();
    const cdp = await page.createCDPSession();
    for (const key of ['q', 'tags']) {
        await page.click(`input[data-key="${key}"]`);
        await page.evaluate((k) => {
            const box = document.querySelector(`input[data-key="${k}"]`);
            box.mark = 1;
            window.ended = 0;
            box.addEventListener('compositionend', () => { window.ended++; });
        }, key);
        for (const text of ['e', 'el', 'elf']) {
            await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
        }
        const mid = await page.evaluate((k) => {
            const box = document.querySelector(`input[data-key="${k}"]`);
            return { same: box.mark === 1, value: box.value, ended: window.ended, seen: k === 'q' ? sheet.state.q : sheet._state._ui.text.tags };
        }, key);
        await cdp.send('Input.insertText', { text: 'elf' });
        const done = await page.evaluate((k) => {
            const box = document.querySelector(`input[data-key="${k}"]`);
            return { same: box.mark === 1, value: box.value };
        }, key);
        assert.deepEqual({ mid, done }, { mid: { same: true, value: 'elf', ended: 0, seen: 'elf' }, done: { same: true, value: 'elf' } }, key);
    }
});

test('a select with focus keeps its node through an async refresh, so the pick being made counts', { skip: missing }, async () => {
    const page = await openDesktop();
    const r = await page.evaluate(() => {
        const sel = document.querySelector('select[data-key="sort"]');
        sel.focus();
        sheet.refresh(); // a lookup answer lands while the picker is open
        const after = document.querySelector('select[data-key="sort"]');
        sel.value = 'top';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return { sameNode: after === sel, attached: sel.isConnected, focused: document.activeElement === sel, state: sheet.state.sort };
    });
    assert.deepEqual(r, { sameNode: true, attached: true, focused: true, state: 'top' });
});

test('a kept select still takes new options and a new value from the re-render', { skip: missing }, async () => {
    const page = await openDesktop();
    const r = await page.evaluate(() => {
        const sel = document.querySelector('select[data-key="sort"]');
        sel.focus();
        window.SORTS = [...window.SORTS, { value: 'tokens', label: 'Most tokens' }];
        sheet.refresh();
        const options = [...sel.options].map(o => o.value);
        sheet._state = { ...sheet._state, sort: 'old' }; // the source changed it (e.g. a saved search ran)
        sheet.refresh();
        return { sameNode: document.querySelector('select[data-key="sort"]') === sel, options, value: sel.value };
    });
    assert.deepEqual(r, { sameNode: true, options: ['new', 'top', 'old', 'tokens'], value: 'old' });
});

test("after a tag chip is tapped, focus stays on that chip, not on the new chosen chip's ✕", { skip: missing }, async () => {
    const page = await openDesktop();
    await page.focus('.fs-chip-grid .fs-tag-chip[data-tag="elf"]');
    await page.keyboard.press('Space');
    const r = await page.evaluate(() => {
        const a = document.activeElement;
        return { tags: sheet.state.tags, inGrid: !!a.closest('.fs-chip-grid'), tag: a.dataset.tag, pressed: a.getAttribute('aria-pressed'), chip: !!document.querySelector('.fs-chips .fs-chip-x[data-tag="elf"]') };
    });
    assert.deepEqual(r, { tags: ['elf'], inGrid: true, tag: 'elf', pressed: 'true', chip: true });
});

test('with the “or” brush, two taps make a group and focus follows each chip though its action changed', { skip: missing }, async () => {
    const page = await openDesktop();
    await page.click('.fs-brush [data-value="or"]');
    const seen = [];
    for (const tag of ['orc', 'dwarf', 'elf']) {
        await page.focus(`.fs-chip-grid .fs-tag-chip[data-tag="${tag}"]`);
        await page.keyboard.press('Space');
        seen.push(await page.evaluate(() => [document.activeElement.dataset.tag, document.activeElement.dataset.op]));
    }
    const state = await page.evaluate(() => ({ tags: sheet.state.tags, anyTags: sheet.state.anyTags }));
    assert.deepEqual(seen, [['orc', 'plus'], ['dwarf', 'ungroup'], ['elf', 'ungroup']]);
    assert.deepEqual(state, { tags: [], anyTags: [['orc', 'dwarf', 'elf']] });
});

test('a tapped chip stays under the finger when the chosen chips above it grow', { skip: missing }, async () => {
    const page = await newPage(chrome, { width: 1200, height: 420 });
    await page.goto(chrome.url('/desktop.html'));
    await page.waitForFunction('window.ready');
    await page.evaluate(() => makeSheet());
    await sleep(350);
    const at = () => page.evaluate(() => document.querySelector('.fs-tag-chip[data-tag="dwarf"]').getBoundingClientRect().top);
    await page.evaluate(() => { const c = document.querySelector('.fs-tag-chip[data-tag="dwarf"]'); c.scrollIntoView({ block: 'center' }); });
    const before = await at();
    await page.click('.fs-tag-chip[data-tag="dwarf"]');
    const after = await at();
    assert.ok(Math.abs(after - before) < 2, `moved from ${before} to ${after}`);
});

test('the tag pager steps through the list, and asks the source for more at the end', { skip: missing }, async () => {
    const page = await openDesktop();
    const r = await page.evaluate(async () => {
        window.TAGS = Array.from({ length: 20 }, (_, i) => ({ slug: `t${i}`, label: `T${i}` }));
        window.moreCalls = [];
        sheet.opts.onMore = (key) => window.moreCalls.push(key);
        const base = sheet.opts.lookups;
        sheet.opts.lookups = (s) => ({ ...base(s), tagsMore: 'More' });
        sheet.refresh();
        const first = document.querySelectorAll('.fs-tag-chip').length;
        document.querySelector('.fs-pager [aria-label="More"]').click();
        const second = [...document.querySelectorAll('.fs-tag-chip')].map(c => c.dataset.tag);
        const range = document.querySelector('.fs-page-range').textContent;
        document.querySelector('.fs-pager [aria-label="More"]').click();
        return { first, second: [second[0], second.length], range, moreCalls: window.moreCalls };
    });
    assert.deepEqual(r, { first: 16, second: ['t16', 4], range: '17–20 of 20+', moreCalls: ['tags'] });
});

test("after an author row is ticked, focus stays on that row, not on the new chip's ✕", { skip: missing }, async () => {
    const page = await openDesktop();
    await page.focus('.fs-rows .fs-check[data-id="chub/bob"]');
    await page.keyboard.press('Space');
    const r = await page.evaluate(() => {
        const a = document.activeElement;
        return { authors: sheet.state.authors, inRow: !!a.closest('.fs-rows'), cls: a.className };
    });
    assert.deepEqual(r, { authors: ['chub/bob'], inRow: true, cls: 'fs-check' });
});

test("a chip's ✕ that removes its chip hands focus to the same control in the list", { skip: missing }, async () => {
    const page = await openDesktop();
    await page.evaluate(() => sheet._dispatch({ type: 'tag', op: 'plus', tag: 'elf' }));
    await page.focus('.fs-chips .fs-chip-x[data-tag="elf"]');
    await page.keyboard.press('Space');
    const r = await page.evaluate(() => ({ tags: sheet.state.tags, inSheet: !!document.activeElement.closest('.fs-panel') }));
    assert.deepEqual(r, { tags: [], inSheet: true });
});

test('phone: Back closes the sheet and commits; opening it pushed a guard', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const overlay = document.getElementById('tSheet');
        const openCls = overlay.className;
        sheet._dispatch({ type: 'set', key: 'q', value: 'phone' });
        const before = { open: window.clHasOpenLayer(), hash: location.hash };
        const closed = window.clCloseTopLayer(); // CL's Tier 2.5 slides it down, then hides it
        await new Promise(res => setTimeout(res, 400));
        return { openCls, before, closed, isOpen: sheet.isOpen(), commits: commits.map(c => c.q), gone: !document.getElementById('tSheet') };
    });
    assert.deepEqual(r, {
        openCls: 'mobile-sheet-overlay', before: { open: true, hash: r.before.hash }, closed: true,
        isOpen: false, commits: ['phone'], gone: true,
    });
    assert.match(r.before.hash, /^#g\d+$/, 'opening the sheet pushed a guard');
    assert.deepEqual(page.errors, []);
});

test('phone: an overlay hidden by other code closes the sheet with commit', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        sheet._dispatch({ type: 'set', key: 'q', value: 'hidden' });
        document.getElementById('tSheet').classList.add('hidden');
        await new Promise(res => setTimeout(res, 20));
        return { isOpen: sheet.isOpen(), commits: commits.map(c => c.q) };
    });
    assert.deepEqual(r, { isOpen: false, commits: ['hidden'] });
});

test('phone: while Back slides the sheet out, the sheet has committed and the next Back goes to the layer below', { skip: missing }, async () => {
    const page = await openPhone();
    const r = await page.evaluate(async () => {
        const below = document.createElement('div');
        below.className = 'dropdown-menu';
        below.dataset.mobileRelocated = '1';
        document.body.insertBefore(below, document.body.firstChild); // a Tags panel the sheet was opened over
        sheet._dispatch({ type: 'set', key: 'q', value: 'phone' });
        const first = window.clCloseTopLayer();
        await new Promise(res => setTimeout(res, 20)); // well inside the 300 ms slide-out
        const mid = { isOpen: sheet.isOpen(), commits: commits.map(c => c.q) };
        const second = window.clCloseTopLayer();
        return { first, mid, second, belowClosed: below.classList.contains('hidden') };
    });
    assert.deepEqual(r, { first: true, mid: { isOpen: false, commits: ['phone'] }, second: true, belowClosed: true });
    await sleep(400);
    assert.equal(await page.$('#tSheet'), null);
});

test('phone: once Show results is tapped the sheet is no longer an open layer, though it is still sliding out', { skip: missing }, async () => {
    const page = await openPhone();
    await page.tap('.fs-show');
    const r = await page.evaluate(() => {
        const overlay = document.getElementById('tSheet');
        return {
            countsOpen: !!document.querySelector('.mobile-sheet-overlay:not(.hidden)'),
            hasOpen: window.clHasOpenLayer(),
            backClosed: window.clCloseTopLayer(),
            drawn: getComputedStyle(overlay).display !== 'none',
            sliding: !overlay.querySelector('.mobile-sheet').classList.contains('open'),
        };
    });
    assert.deepEqual(r, { countsOpen: false, hasOpen: false, backClosed: false, drawn: true, sliding: true });
    await sleep(400);
    assert.equal(await page.$('#tSheet'), null);
});

test('wide panel: closing hides the overlay at once and keeps it drawn while it slides out', { skip: missing }, async () => {
    const page = await openDesktop();
    await page.click('.fs-show');
    const r = await page.evaluate(() => {
        const overlay = document.getElementById('tSheet');
        return { hidden: overlay.classList.contains('hidden'), drawn: getComputedStyle(overlay).display !== 'none' };
    });
    assert.deepEqual(r, { hidden: true, drawn: true });
    await sleep(400);
    assert.equal(await page.$('#tSheet'), null);
});

// ── M7: the sheet as a dialog, for keyboard and screen-reader use ──

test('wide panel: opening focuses the sheet itself (not Reset), and the sheet is a modal dialog', { skip: missing }, async () => {
    const page = await openDesktop();
    const r = await page.evaluate(() => {
        const s = document.querySelector('#tSheet .fs-panel');
        return { focused: document.activeElement === s, modal: s.getAttribute('aria-modal'), role: s.getAttribute('role') };
    });
    assert.deepEqual(r, { focused: true, modal: 'true', role: 'dialog' });
});

test('wide panel: Tab and Shift+Tab stay inside the sheet', { skip: missing }, async () => {
    const page = await openDesktop();
    const inside = () => page.evaluate(() => !!document.activeElement?.closest('#tSheet'));
    for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        assert.equal(await inside(), true, `Tab ${i + 1} left the sheet`);
    }
    await page.keyboard.down('Shift');
    for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        assert.equal(await inside(), true, `Shift+Tab ${i + 1} left the sheet`);
    }
    await page.keyboard.up('Shift');
});

test('wide panel: closing gives focus back to what opened the sheet', { skip: missing }, async () => {
    const page = await newPage(chrome, { width: 1200, height: 800 });
    await page.goto(chrome.url('/desktop.html'));
    await page.waitForFunction('window.ready');
    await page.evaluate(() => {
        const b = document.createElement('button');
        b.id = 'opener';
        b.textContent = 'Filters';
        document.body.prepend(b);
        b.focus();
        makeSheet();
    });
    await sleep(350);
    await page.keyboard.press('Escape');
    await sleep(50);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener');
});
