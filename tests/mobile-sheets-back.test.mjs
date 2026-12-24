// CL's phone sheets (library-mobile.js) and its Back stack: a sheet sliding down after Back or its
// own close is already closed, so a second Back right after it reaches the layer below.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

const PHONE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/app/library-mobile.css">
<style>body { margin: 0; font: 16px sans-serif } .hidden { display: none }</style></head><body>
<div class="topbar"><div class="search-area"><div class="search-box"><input id="searchInput"></div></div></div>
<select id="sortSel" aria-label="Sort"><option value="a">A</option><option value="b">B</option></select>
<div id="under" class="mobile-sheet-overlay"><div class="mobile-sheet-backdrop"></div><div class="mobile-sheet open">Under</div></div>
<script>window.computeMobileMode = () => true;</script>
<script src="/app/library-mobile.js"></script>
<script>window.ready = true;</script></body></html>`;

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/phone.html': PHONE }); });
after(async () => { await chrome?.close(); });

async function phone() {
    const page = await newPage(chrome, { width: 390, height: 800, mobile: true });
    await page.goto(chrome.url('/phone.html'));
    await page.waitForFunction(() => window.ready && typeof window.clCloseTopLayer === 'function', { timeout: 5000 });
    return page;
}

const openSelector = (page) => page.evaluate(async () => {
    window.openSelectorSheetFromSelect(document.getElementById('sortSel'));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const overlays = [...document.querySelectorAll('.mobile-sheet-overlay')];
    return overlays.at(-1).id !== 'under' && overlays.at(-1).querySelector('.mobile-sheet').classList.contains('open');
});

test('phone: a second Back during the slide-out of the top sheet closes the sheet under it', { skip: missing }, async () => {
    const page = await phone();
    try {
        assert.equal(await openSelector(page), true);
        const out = await page.evaluate(async () => {
            const top = [...document.querySelectorAll('.mobile-sheet-overlay')].at(-1);
            const first = window.clCloseTopLayer();
            const second = window.clCloseTopLayer();
            const under = document.getElementById('under');
            const r = { first, second, underOpen: under.querySelector('.mobile-sheet').classList.contains('open') };
            await new Promise(res => setTimeout(res, 400));
            r.topHidden = top.classList.contains('hidden');
            r.underHidden = under.classList.contains('hidden');
            r.third = window.clCloseTopLayer();
            return r;
        });
        assert.deepEqual(out, { first: true, second: true, underOpen: false, topHidden: true, underHidden: true, third: false });
    } finally { await page.close(); }
});

test("phone: right after a sheet's own close (backdrop tap), Back goes to the layer below", { skip: missing }, async () => {
    const page = await phone();
    try {
        assert.equal(await openSelector(page), true);
        const out = await page.evaluate(() => {
            const top = [...document.querySelectorAll('.mobile-sheet-overlay')].at(-1);
            top.querySelector('.mobile-sheet-backdrop').click();
            const back = window.clCloseTopLayer();
            return { back, underOpen: document.querySelector('#under .mobile-sheet').classList.contains('open') };
        });
        assert.deepEqual(out, { back: true, underOpen: false });
    } finally { await page.close(); }
});

test('phone: a sheet opened again while it is still sliding down stays open', { skip: missing }, async () => {
    const page = await phone();
    try {
        assert.equal(await openSelector(page), true);
        const out = await page.evaluate(async () => {
            const top = [...document.querySelectorAll('.mobile-sheet-overlay')].at(-1);
            top.querySelector('.mobile-sheet-backdrop').click();
            await new Promise(r => setTimeout(r, 100));
            window.openSelectorSheetFromSelect(document.getElementById('sortSel'));
            await new Promise(r => setTimeout(r, 400));
            return { hidden: top.classList.contains('hidden'), open: top.querySelector('.mobile-sheet').classList.contains('open'), isTop: window.clHasOpenLayer() };
        });
        assert.deepEqual(out, { hidden: false, open: true, isTop: true });
    } finally { await page.close(); }
});

test('plain mobile Chrome: typed search text alone does not ask "Leave site?"; an open sheet does (re-review Minor 13)', { skip: missing }, async () => {
    const page = await phone();
    try {
        const out = await page.evaluate(() => {
            window.getCurrentView = () => 'characters';
            document.getElementById('searchInput').value = 'elf';
            const asks = () => {
                const e = new Event('beforeunload', { cancelable: true });
                window.dispatchEvent(e);
                return e.defaultPrevented;
            };
            const withSheet = asks();
            document.getElementById('under').classList.add('hidden');
            const textOnly = asks();
            return { withSheet, textOnly, backStillClears: window.clHasOpenLayer() };
        });
        assert.deepEqual(out, { withSheet: true, textOnly: false, backStillClears: true });
    } finally { await page.close(); }
});
