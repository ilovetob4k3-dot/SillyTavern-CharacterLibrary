import { test } from 'node:test';
import assert from 'node:assert/strict';

// Drive the plugin's routes through a fake router, with Saucepan's API faked at fetch.
const routes = {};
const router = new Proxy({}, { get: (_, method) => (path, ...handlers) => { routes[`${String(method).toUpperCase()} ${path}`] = handlers.at(-1); } });
const realFetch = globalThis.fetch;
let upstream = null;
globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('https://saucepan.ai/')) return upstream(String(url), opts);
    return realFetch(url, opts);
};
const { init } = await import('../index.js');
await init(router);

function call(key, body) {
    return new Promise((resolve) => {
        const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); } };
        routes[key]({ body, query: {}, params: {}, user: { profile: { admin: true } } }, res);
    });
}

test('saucepan-me returns only id and handle', async () => {
    let seen = null;
    upstream = async (url, opts) => {
        seen = { url, auth: opts?.headers?.Authorization };
        return new Response(JSON.stringify({ id: 'u1', handle: 'CaptainGary', email: 'secret@example.com', name: 'S' }), { status: 200 });
    };
    await call('POST /saucepan-set-token', { token: 'tok123' });
    const r = await call('GET /saucepan-me');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { id: 'u1', handle: 'CaptainGary' });
    assert.equal(seen.url, 'https://saucepan.ai/api/v1/users/me/edit');
    assert.equal(seen.auth, 'Bearer tok123');
});

test('saucepan-me passes the upstream status on failure', async () => {
    upstream = async () => new Response('{"error":"nope"}', { status: 401 });
    const r = await call('GET /saucepan-me');
    assert.equal(r.status, 401);
    assert.ok(r.body.error);
});

test('package version is 1.13.1', async () => {
    const pkg = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.version, '1.13.1');
});
