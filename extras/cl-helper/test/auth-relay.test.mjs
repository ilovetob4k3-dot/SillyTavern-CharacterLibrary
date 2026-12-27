// When SillyTavern sits behind a login (the CL app's gate, or ST's own basic auth), a request that
// carries a site's own Authorization cannot go through ST's proxy: that header is the login. CL
// sends it here instead, with the site's token in X-CL-Auth, and cl-helper sets it on the way out.
// Only to the sources' API hosts, only https.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeRouter, call } from './helpers/plugin-harness.mjs';

const { init } = await import('../index.js');
const { routes, router } = makeRouter();
await init(router);

const real = globalThis.fetch;
after(() => { globalThis.fetch = real; });
let asked;
let answer;
beforeEach(() => {
    asked = [];
    answer = () => new Response('{"results":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (url, init = {}) => { asked.push({ url: String(url), ...init }); return answer(); };
});

const relay = (body, auth = 'Bearer wy-token') => call(routes, 'POST /auth-relay', { body, headers: auth ? { 'x-cl-auth': auth } : {} });

test('a source’s request goes out with its own Authorization, method, headers and body', async () => {
    const r = await relay({
        url: 'https://api.wyvern.chat/exploreSearch/characters?sort=votes',
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Cookie: 'no', Host: 'evil', Authorization: 'Basic bG9naW4=' },
        body: '{"a":1}',
    });
    assert.equal(r.status, 200);
    assert.equal(r.body, '{"results":[]}');
    assert.equal(asked.length, 1);
    const out = asked[0];
    assert.equal(out.url, 'https://api.wyvern.chat/exploreSearch/characters?sort=votes');
    assert.equal(out.method, 'POST');
    assert.equal(out.body, '{"a":1}');
    assert.equal(out.headers.Authorization, 'Bearer wy-token', 'the site’s token, not the login');
    assert.equal(out.headers.Accept, 'application/json');
    assert.equal(out.headers['Content-Type'], 'application/json');
    for (const gone of ['Cookie', 'Host', 'cookie', 'host']) assert.equal(gone in out.headers, false, gone);
});

test('the site’s answer comes back as it was, errors included', async () => {
    answer = () => new Response('{"error":"expired"}', { status: 401, headers: { 'content-type': 'application/json' } });
    const r = await relay({ url: 'https://api.chub.ai/api/timeline/v1', method: 'GET' });
    assert.equal(r.status, 401);
    assert.equal(r.body, '{"error":"expired"}');
});

test('only the sources’ API hosts, only https', async () => {
    for (const url of ['https://evil.example/x', 'http://api.wyvern.chat/x', 'https://api.wyvern.chat.evil.example/x', 'https://127.0.0.1:8000/api/settings', 'file:///etc/passwd', 'not a url']) {
        const r = await relay({ url, method: 'GET' });
        assert.equal(r.status, 403, url);
    }
    assert.equal(asked.length, 0);
});

test('a bad method, a missing token or an oversized one is refused', async () => {
    assert.equal((await relay({ url: 'https://api.wyvern.chat/x', method: 'TRACE' })).status, 400);
    assert.equal((await relay({ url: 'https://api.wyvern.chat/x', method: 'GET' }, null)).status, 400);
    assert.equal((await relay({ url: 'https://api.wyvern.chat/x', method: 'GET' }, 'x'.repeat(5000))).status, 400);
    assert.equal(asked.length, 0);
});
