// Settings > Online > JanitorAI: the notice for an account an earlier capture left changed
// (cl-helper's pendingRestore), and feedback from the browser's Stop button. Run from app/library.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFunctions } from './helpers/extract-functions.mjs';

const LIBRARY = new URL('../app/library.js', import.meta.url);
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function classList(initial = []) {
    const set = new Set(initial);
    return {
        add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c),
        toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
    };
}
function fakeDom() {
    const byId = {};
    const document = {
        getElementById: (id) => byId[id] || null,
        createElement: (tag) => ({ tag, id: '', className: '', innerHTML: '', classList: classList() }),
    };
    const anchor = { id: 'janitoraiManagedStatusRow', after(el) { this.next = el; byId[el.id] = el; } };
    return { document, anchor, byId };
}
const PENDING = [{
    characterId: '11111111-2222-3333-4444-555555555555', at: Date.UTC(2026, 11, 23, 3, 0),
    failed: ['settings', 'persona'], willRetry: true,
    manual: ['In JanitorAI, open API settings: switch the API back to "openai", and set the context length back to 8000.', 'In JanitorAI, delete the persona named "A1B2<x>".'],
}];

test('an account a capture left changed is shown, with what will be and what can be put back by hand (re-review Minor 5)', () => {
    const { document, anchor } = fakeDom();
    const ctx = loadFunctions(LIBRARY, ['renderJanitoraiPendingRestore'], { document, escapeHtml });
    ctx.renderJanitoraiPendingRestore(anchor, PENDING);
    const row = anchor.next;
    assert.ok(row, 'no notice row was added');
    assert.equal(row.classList.contains('cl-hidden'), false);
    assert.match(row.innerHTML, /earlier JanitorAI capture left your account changed/i);
    assert.match(row.innerHTML, /switch the API back to &quot;openai&quot;/);
    assert.match(row.innerHTML, /A1B2&lt;x&gt;/, 'text must be escaped');
    assert.match(row.innerHTML, /puts it back/i);
    // Gone once nothing is pending; the same row is reused, not duplicated.
    ctx.renderJanitoraiPendingRestore(anchor, []);
    assert.equal(row.classList.contains('cl-hidden'), true);
    ctx.renderJanitoraiPendingRestore(anchor, PENDING);
    assert.equal(anchor.next, row);
});

test('the status refresh shows the notice in endpoint mode too, not only with the managed browser', () => {
    const src = readFileSync(LIBRARY, 'utf8');
    const start = src.indexOf('async function refreshJanitoraiManagedStatus()');
    const body = src.slice(start, src.indexOf('\n    }\n', start));
    assert.ok(start > 0);
    const render = body.indexOf('renderJanitoraiPendingRestore(');
    const modeGate = body.indexOf("!== 'managed'");
    assert.ok(render > 0, 'refreshJanitoraiManagedStatus must render pendingRestore');
    assert.ok(modeGate < 0 || modeGate > render, 'the managed-only early return must come after the notice');
    // Endpoint mode refreshes it too (it used to refresh only in managed mode).
    const apply = src.slice(src.indexOf('function applyJanitoraiBrowserMode()'), src.indexOf('function applyJanitoraiBrowserMode()') + 1600);
    assert.doesNotMatch(apply, /if \(managed\) refreshJanitoraiManagedStatus\(\);/);
});

function stopFns(answer) {
    const toasts = [];
    let release;
    const gate = new Promise(r => { release = r; });
    const ctx = loadFunctions(LIBRARY, ['stopJanitoraiManagedBrowser', 'janitoraiStopMessage'], {
        apiRequest: async () => { await gate; return answer; },
        showToast: (text, type) => toasts.push([type, text]),
    });
    return { ctx, toasts, release };
}
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

test('Stop shows it is working, then what it stopped (re-review Minor 9)', async () => {
    const { ctx, toasts, release } = stopFns(json({ ok: true, stopped: 1, cleanupFinished: true }));
    const btn = { innerHTML: 'Stop', disabled: false };
    let refreshed = 0;
    const done = ctx.stopJanitoraiManagedBrowser(btn, () => { refreshed++; });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(btn.disabled, true);
    assert.match(btn.innerHTML, /fa-spin/);
    release();
    await done;
    assert.equal(btn.innerHTML, 'Stop');
    assert.equal(btn.disabled, false);
    assert.equal(refreshed, 1);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0][0], 'success');
    assert.match(toasts[0][1], /1 running extraction/);
});

test('Stop says so when an extraction did not finish cleaning up in time', async () => {
    const { ctx, toasts, release } = stopFns(json({ ok: true, stopped: 2, cleanupFinished: false }));
    release();
    await ctx.stopJanitoraiManagedBrowser({ innerHTML: 'Stop', disabled: false }, () => {});
    assert.equal(toasts[0][0], 'warning');
    assert.match(toasts[0][1], /did not finish/);
    assert.match(toasts[0][1], /next/);
});

test('Stop with nothing running, and a failed Stop', async () => {
    let s = stopFns(json({ ok: true, stopped: 0, cleanupFinished: true }));
    s.release();
    await s.ctx.stopJanitoraiManagedBrowser({ innerHTML: 'Stop', disabled: false }, () => {});
    assert.deepEqual(s.toasts.map(t => t[0]), ['success']);
    s = stopFns(json({ ok: false, error: 'boom' }, 500));
    s.release();
    await s.ctx.stopJanitoraiManagedBrowser({ innerHTML: 'Stop', disabled: false }, () => {});
    assert.equal(s.toasts[0][0], 'error');
    assert.match(s.toasts[0][1], /boom/);
});
