import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRouter, call } from './helpers/plugin-harness.mjs';

// cl-helper keeps one set of site sign-ins (and one JanitorAI browser) for the whole SillyTavern
// server. On a server with several user accounts, only an admin may use them; otherwise any user
// could act on the account of whoever signed in last.
const { init } = await import('../index.js');
const { routes, router } = makeRouter();
await init(router);

const NON_ADMIN = { profile: { handle: 'guest', admin: false } };

test('a non-admin SillyTavern user cannot use the shared site sign-ins', async () => {
    for (const key of ['GET /saucepan-me', 'POST /saucepan-set-token', 'POST /janitorai-browser-fetch',
        'POST /janitorai-browser-login', 'GET /janitorai-managed/status', 'GET /ct-session', 'GET /pixiv-session',
        'GET /civitai-session', 'GET /dc-session', 'POST /saucepan-capture']) {
        const r = await call(routes, key, { user: NON_ADMIN, body: { token: 'x', path: '/hampter/x' } });
        assert.equal(r.status, 403, key);
        assert.match(r.body.error, /admin/i, key);
    }
});

test('a request without a SillyTavern user is refused too', async () => {
    const r = await call(routes, 'GET /saucepan-me', { user: null });
    assert.equal(r.status, 403);
});

test('routes with no sign-in behind them stay open to every user', async () => {
    const r = await call(routes, 'GET /health', { user: NON_ADMIN });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
});

test('browser-fetch writes only follow and unfollow, with a creator id', async () => {
    const bad = [
        { path: '/hampter/profiles/mine', method: 'POST', jsonBody: { name: 'x' } },
        { path: '/hampter/characters', method: 'POST', jsonBody: { userId: 'u1' } },
        { path: '/hampter/following/follow', method: 'POST', jsonBody: { userId: 'u1', extra: 1 } },
        { path: '/hampter/following/follow', method: 'POST', jsonBody: { userId: 42 } },
        { path: '/hampter/following/follow', method: 'POST' },
        { path: '/hampter/following/follow?x=1', method: 'POST', jsonBody: { userId: 'u1' } },
    ];
    for (const body of bad) {
        const r = await call(routes, 'POST /janitorai-browser-fetch', { body });
        assert.equal(r.status, 400, JSON.stringify(body));
    }
});

test('browser-fetch reads send no body', async () => {
    const r = await call(routes, 'POST /janitorai-browser-fetch', { body: { path: '/hampter/characters/x', jsonBody: { a: 1 } } });
    assert.equal(r.status, 400);
});
