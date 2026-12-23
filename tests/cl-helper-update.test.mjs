// Settings > Info's cl-helper banner and Update dialog (app/library.js), run from their real source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFunctions } from './helpers/extract-functions.mjs';

const LIBRARY = new URL('../app/library.js', import.meta.url);

function classList(initial = []) {
    const set = new Set(initial);
    return {
        add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c),
        toggle: (c, force) => { const on = force === undefined ? !set.has(c) : !!force; if (on) set.add(c); else set.delete(c); return on; },
    };
}
function dom() {
    const els = {};
    for (const id of ['clHelperStatusGroup', 'clHelperUpdateBanner', 'clHelperStatusOk', 'clHelperStatusMissing',
        'clHelperStatusVersion', 'clHelperUpdateTitle', 'clHelperUpdateBody', 'clHelperUpdateActions']) {
        els[id] = { id, textContent: '', innerHTML: '', classList: classList(['cl-hidden']) };
    }
    return { els, document: { getElementById: (id) => els[id] || null } };
}
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });
const STATE = 'let _clHelperRunningVersion = null; let _clHelperAvailable = false; let _clHelperProbed = false; let _galleryThumbsAvailable = false;';

function bannerFns(bundled, extra = {}) {
    const { els, document } = dom();
    const ctx = loadFunctions(LIBRARY, ['refreshClHelperUpdateBanner', 'checkClHelperPlugin', 'compareVersions'], {
        document, debugLog() {}, _fetchBundledClHelperVersion: async () => bundled, ...extra,
    }, STATE);
    return { ctx, els };
}

test('an incomplete helper shows the Update banner even when the versions match', async () => {
    const { ctx, els } = bannerFns('1.14.0');
    await ctx.refreshClHelperUpdateBanner(true, '1.14.0', false, true, { missing: ['janitor-lore.js', 'saucepan-lore.js'] });
    assert.equal(els.clHelperUpdateBanner.classList.contains('cl-hidden'), false);
    assert.equal(els.clHelperStatusGroup.classList.contains('cl-hidden'), true);
    assert.match(els.clHelperUpdateTitle.textContent, /incomplete/i);
    assert.match(els.clHelperUpdateTitle.textContent, /janitor-lore\.js, saucepan-lore\.js/);
    assert.match(els.clHelperUpdateBody.textContent, /Update/);
    assert.equal(els.clHelperUpdateActions.classList.contains('cl-hidden'), false);
});

test('a complete helper at the bundled version shows no banner', async () => {
    const { ctx, els } = bannerFns('1.14.0');
    await ctx.refreshClHelperUpdateBanner(true, '1.14.0', false, true, null);
    assert.equal(els.clHelperUpdateBanner.classList.contains('cl-hidden'), true);
    assert.equal(els.clHelperStatusOk.classList.contains('cl-hidden'), false);
});

test('the /health check passes incomplete on to the banner', async () => {
    const { ctx, els } = bannerFns('1.14.0', {
        apiRequest: async () => json({ ok: true, version: '1.14.0', admin: true, incomplete: true, missing: ['jiuguan-webview.js'] }),
    });
    assert.equal(await ctx.checkClHelperPlugin(), true);
    await new Promise(r => setTimeout(r, 0));
    assert.equal(els.clHelperUpdateBanner.classList.contains('cl-hidden'), false);
    assert.match(els.clHelperUpdateTitle.textContent, /jiuguan-webview\.js/);
});

function dialogFns(routes, files = {}) {
    let shown = null;
    const ctx = loadFunctions(LIBRARY, ['performClHelperSelfUpdate', 'compareVersions', 'clHelperFallbackUpdateFiles'], {
        document: dom().document,
        apiRequest: async (url) => (routes[url] ? routes[url]() : json({}, 404)),
        fetch: async (url) => {
            const name = String(url).split('/').pop();
            return name in files ? { ok: true, status: 200, text: async () => files[name], json: async () => JSON.parse(files[name]) } : { ok: false, status: 404 };
        },
        showConfirm: async (opts) => { shown = opts; return false; },
        showToast() {},
    });
    const btn = { innerHTML: 'Update', disabled: false };
    return { run: () => ctx.performClHelperSelfUpdate(btn), shown: () => shown };
}

test('the Update dialog lists the files the running helper says it will copy', async () => {
    const { run, shown } = dialogFns({
        '/plugins/cl-helper/health': () => json({ ok: true, version: '1.14.0', installPath: '/st/plugins/cl-helper' }),
        '/plugins/cl-helper/self-update-plan': () => json({ ok: true, version: '1.15.0', files: [
            { name: 'index.js', bytes: 4096 }, { name: 'janitor-lore.js', bytes: 100 }, { name: 'brand-new.js', bytes: 10 }, { name: 'package.json', bytes: 300 },
        ] }),
    });
    await run();
    const list = Array.from(shown().content.find(c => c.type === 'list').items, i => i.text);
    assert.deepEqual(list, ['index.js (4.0 KB)', 'janitor-lore.js (100 B)', 'brand-new.js (10 B)', 'package.json (300 B)']);
    const kv = shown().content.find(c => c.type === 'kv').items.map(i => i.value).join(' ');
    assert.match(kv, /v1\.15\.0/);
    assert.match(kv, /currently v1\.14\.0/);
});

test('an older helper without the plan route: its own short list, and a note that a second Update follows', async () => {
    const files = { 'package.json': '{"name":"cl-helper","version":"1.14.0"}', 'index.js': 'x'.repeat(2048) };
    const { run, shown } = dialogFns({
        '/plugins/cl-helper/health': () => json({ ok: true, version: '1.12.2', installPath: '/st/plugins/cl-helper' }),
    }, files);
    await run();
    const list = Array.from(shown().content.find(c => c.type === 'list').items, i => i.text);
    assert.deepEqual(list, ['package.json (39 B)', 'index.js (2.0 KB)']);
    const notes = shown().content.filter(c => c.type === 'note').map(c => c.text).join(' ');
    assert.match(notes, /Update once more/);
});
