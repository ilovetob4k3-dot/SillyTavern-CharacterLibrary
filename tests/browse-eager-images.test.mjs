// Opening a source loads the pictures already on screen straight away. It must measure every card first
// and only then start loading: starting a picture touches its style, so measuring the next card after it
// made the browser redo the page's layout once per card (the top cost of opening and scrolling Online).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();
globalThis.showToast = () => {};
await import('../modules/core-api.js');
const { BrowseView } = await import('../modules/providers/browse-view.js');

function fakeGrid(tops, log) {
    const imgs = tops.map((top, i) => {
        const style = {};
        let src = '';
        return {
            dataset: { src: `https://img.example/${i}.png` },
            style: new Proxy(style, { set(t, k, v) { log.push(`style ${i}`); t[k] = v; return true; } }),
            get src() { return src; },
            set src(v) { log.push(`load ${i}`); src = v; },
            complete: false, naturalWidth: 0,
            getBoundingClientRect() { log.push(`measure ${i}`); return { top, bottom: top + 300 }; },
            closest: () => null,
            addEventListener() {}, removeEventListener() {},
        };
    });
    return { querySelectorAll: () => imgs };
}

test('loads every on-screen picture, measuring all the cards before it starts loading any', () => {
    const log = [];
    globalThis.innerHeight = 800;
    BrowseView.prototype.eagerLoadVisibleImages.call({}, fakeGrid([0, 400, 900, 3000], log));
    const firstLoad = log.findIndex(s => s.startsWith('load') || s.startsWith('style'));
    assert.ok(firstLoad > 0);
    assert.deepEqual(log.slice(0, firstLoad), ['measure 0', 'measure 1', 'measure 2', 'measure 3']);
    assert.deepEqual(log.filter(s => s.startsWith('load')), ['load 0', 'load 1', 'load 2'], 'the card far below the screen waits for scrolling');
});

test('skips pictures that already failed and ones already loading', () => {
    const log = [];
    globalThis.innerHeight = 800;
    const grid = fakeGrid([0, 100, 200], log);
    const [a, b] = grid.querySelectorAll();
    a.dataset.failed = '1';
    b.src = b.dataset.src;
    log.length = 0;
    BrowseView.prototype.eagerLoadVisibleImages.call({}, grid);
    assert.deepEqual(log.filter(s => s.startsWith('load')), ['load 2']);
});

test('measures each card rather than the picture inside it, so off-screen cards stay unrendered', () => {
    const log = [];
    globalThis.innerHeight = 800;
    const grid = fakeGrid([0, 2000], log);
    for (const [i, img] of grid.querySelectorAll().entries()) {
        const top = i === 0 ? 0 : 2000;
        const card = { getBoundingClientRect() { log.push(`measure card ${i}`); return { top, bottom: top + 400 }; } };
        img.closest = (sel) => (sel === '.browse-card' ? card : null);
    }
    BrowseView.prototype.eagerLoadVisibleImages.call({}, grid);
    assert.deepEqual(log.filter(s => s.startsWith('measure')), ['measure card 0', 'measure card 1']);
    assert.deepEqual(log.filter(s => s.startsWith('load')), ['load 0']);
});
