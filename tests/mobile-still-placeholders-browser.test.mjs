// On the phone, nothing on a card animates while it waits: the shimmer over a loading picture repainted
// every waiting card on every frame, which cost more than a third of the main thread while scrolling a
// big library. (The favourite's pulsing glow was already off on the phone.) The computer keeps both.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromeMissing, startChrome, newPage } from './helpers/chrome.mjs';

const missing = chromeMissing() || false;

const page = (htmlClass) => `<!DOCTYPE html><html class="${htmlClass}"><head><meta charset="utf-8">
<link rel="stylesheet" href="/app/library.css">
<link rel="stylesheet" href="/app/library-mobile.css">
<link rel="stylesheet" href="/modules/providers/browse-shared.css">
<link rel="stylesheet" href="/modules/chats.css"></head><body>
<div class="character-grid">
  <div class="char-card" id="loading"><img class="card-image" alt=""></div>
  <div class="char-card loaded is-favorite" id="fav"><div class="favorite-indicator"></div><img class="card-image" alt=""></div>
</div>
<div class="browse-card"><div class="browse-card-image" id="browse"><img alt=""></div></div>
<div class="chat-avatar-wrap" id="chat"><img alt=""></div>
<div class="chat-group-composite chat-group-composite-2" id="group"><img alt=""><img alt=""></div>
<script>
window.moving = () => {
    const anim = (el, pseudo) => { const cs = getComputedStyle(el, pseudo); return cs.display !== 'none' && cs.content !== 'none' && cs.animationName !== 'none'; };
    return {
        loadingCard: anim(document.getElementById('loading'), '::after'),
        favourite: anim(document.querySelector('#fav .favorite-indicator'), null),
        browseCard: anim(document.getElementById('browse'), '::before'),
        chatAvatar: anim(document.getElementById('chat'), '::before'),
        groupAvatar: anim(document.getElementById('group'), '::before'),
    };
};
</script></body></html>`;

let chrome;
before(async () => { if (!missing) chrome = await startChrome({ '/phone.html': page('cl-mobile'), '/computer.html': page('') }); });
after(async () => { await chrome?.close(); });

async function open(path) {
    const p = await newPage(chrome, { width: 390, height: 844, mobile: true });
    await p.goto(chrome.url(path));
    return p;
}

test('on the phone, loading cards, favourites and avatars sit still', { skip: missing }, async () => {
    const p = await open('/phone.html');
    assert.deepEqual(await p.evaluate(() => moving()), { loadingCard: false, favourite: false, browseCard: false, chatAvatar: false, groupAvatar: false });
});

test('on the computer the shimmer and the favourite glow still move', { skip: missing }, async () => {
    const p = await open('/computer.html');
    assert.deepEqual(await p.evaluate(() => moving()), { loadingCard: true, favourite: true, browseCard: true, chatAvatar: true, groupAvatar: true });
});
