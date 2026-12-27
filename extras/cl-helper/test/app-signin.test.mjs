// Inside the CL phone app, sign-in happens on the site's own page in the app's browser. Afterwards
// cl-helper reads what CL needs from that browser: CharacterTavern's session cookie, Chub's token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRouter, call } from './helpers/plugin-harness.mjs';

const { init, readAppSignin } = await import('../index.js');
const { routes, router } = makeRouter();
await init(router);

/** A stand-in for a page in the app's browser. */
function fakePage({ cookies = [], storage = {} } = {}) {
    const seen = { urls: [], went: [], scripts: [] };
    return {
        seen,
        async cookies(urls) { seen.urls.push(...urls); return cookies; },
        async goto(url) { seen.went.push(url); },
        async evaluate(expr) {
            seen.scripts.push(expr);
            const key = /getItem\((['"])([^'"]+)\1\)/.exec(expr)?.[2];
            return key in storage ? storage[key] : null;
        },
    };
}

test('CharacterTavern: the session cookie, and when it runs out', async () => {
    const page = fakePage({ cookies: [
        { name: 'cf_clearance', value: 'no', domain: '.character-tavern.com', expires: 1900000000 },
        { name: 'session', value: 'abc123', domain: 'character-tavern.com', expires: 1800000000 },
    ] });
    assert.deepEqual(await readAppSignin('chartavern', page), { ok: true, value: 'abc123', expires: 1800000000000 });
    assert.deepEqual(page.seen.urls, ['https://character-tavern.com/']);
    assert.deepEqual(page.seen.went, [], 'cookies need no page load');
});

test('CharacterTavern: signed out, or a session cookie for another site, is not a sign-in', async () => {
    assert.deepEqual(await readAppSignin('chartavern', fakePage()), { ok: false, signedIn: false });
    const other = fakePage({ cookies: [{ name: 'session', value: 'x', domain: 'evil.example', expires: -1 }] });
    assert.deepEqual(await readAppSignin('chartavern', other), { ok: false, signedIn: false });
    const blank = fakePage({ cookies: [{ name: 'session', value: '', domain: 'character-tavern.com', expires: -1 }] });
    assert.deepEqual(await readAppSignin('chartavern', blank), { ok: false, signedIn: false });
});

test('Chub: the token the site keeps, read on chub.ai itself', async () => {
    const page = fakePage({ storage: { URQL_TOKEN: 'tok-1' } });
    assert.deepEqual(await readAppSignin('chub', page), { ok: true, value: 'tok-1' });
    assert.deepEqual(page.seen.went, ['https://chub.ai/']);
    assert.deepEqual(await readAppSignin('chub', fakePage()), { ok: false, signedIn: false });
    assert.deepEqual(await readAppSignin('chub', fakePage({ storage: { URQL_TOKEN: '   ' } })), { ok: false, signedIn: false });
});

test('no other site', async () => {
    await assert.rejects(readAppSignin('janitorai.com/../x', fakePage()), /No app sign-in for/);
});

test('the route: admins only, and only inside the app', async () => {
    const nonAdmin = await call(routes, 'POST /app-signin-read', { user: { profile: { admin: false } }, body: { site: 'chub' } });
    assert.equal(nonAdmin.status, 403);
    const saved = process.env.JIUGUAN_WEBVIEW_CONTROL;
    delete process.env.JIUGUAN_WEBVIEW_CONTROL;
    try {
        const outside = await call(routes, 'POST /app-signin-read', { body: { site: 'chub' } });
        assert.equal(outside.status, 409);
        assert.match(outside.body.error, /CL app/);
        const unknown = await call(routes, 'POST /app-signin-read', { body: { site: 'elsewhere' } });
        assert.equal(unknown.status, 400);
    } finally {
        if (saved !== undefined) process.env.JIUGUAN_WEBVIEW_CONTROL = saved;
    }
});
