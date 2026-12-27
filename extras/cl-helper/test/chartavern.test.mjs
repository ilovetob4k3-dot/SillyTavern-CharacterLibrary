import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeRouter, call } from './helpers/plugin-harness.mjs';

// CharacterTavern dropped its JSON API in December 2026: its pages now read <page>/__data.json.
const { init } = await import('../index.js');
const { routes, router } = makeRouter();
await init(router);

const real = globalThis.fetch;
after(() => { globalThis.fetch = real; });
let asked;
let answer;
beforeEach(() => {
    asked = [];
    globalThis.fetch = async (url, init = {}) => { asked.push({ url: String(url), cookie: init.headers?.Cookie }); return answer(); };
});

const proxy = (path) => call(routes, 'GET /ct-proxy/*', { params: { 0: path.replace(/^\//, '').split('?')[0] }, url: `/ct-proxy${path}` });

test('the proxy reads the pages the catalogue, cards and creators come from', async () => {
    answer = () => new Response('{"type":"data"}', { headers: { 'content-type': 'text/sveltekit-data' } });
    for (const path of ['/search/cards/__data.json?query=elf&page=2', '/character/some%20one/a_card/__data.json', '/author/some%20one/__data.json?page=1', '/api/search/suggestions?query=a&mode=creator']) {
        const r = await proxy(path);
        assert.equal(r.status, 200, path);
        assert.equal(asked.at(-1).url, `https://character-tavern.com${path}`);
    }
});

test('and nothing else on the site', async () => {
    answer = () => new Response('{}');
    for (const path of ['/api/account/delete', '/settings/__data.json', '/character/a/b/edit/__data.json', '/search/cards', '/author/a/../../login/__data.json']) {
        assert.equal((await proxy(path)).status, 403, path);
    }
    assert.equal(asked.length, 0);
});

/** The two nodes the check asks for: the layout (who is signed in) and the results. */
const page = ({ user, warnings = [] }) => {
    const layout = user ? [{ user: 1 }, { id: 2 }, 'u1'] : [{ user: 1 }, null];
    const results = [{ searchResults: 1 }, { hits: 2 }, [3, 5], { path: 4, contentWarnings: 7 }, 'a/b', { path: 6, contentWarnings: 8 }, 'c/d', [], warnings.map((_, i) => 9 + i), ...warnings];
    return new Response(JSON.stringify({ type: 'data', nodes: [{ type: 'data', data: layout }, { type: 'skip' }, { type: 'data', data: results }] }) + '\n', { headers: { 'content-type': 'text/sveltekit-data' } });
};
const signIn = () => call(routes, 'POST /ct-set-cookie', { body: { cookie: 'session=abc' } });

test('a session the site knows is valid, with mature cards when they are listed', async () => {
    await signIn();
    answer = () => page({ user: true, warnings: ['Violence'] });
    let r = await call(routes, 'GET /ct-validate');
    assert.equal(r.body.valid, true);
    assert.equal(r.body.hasNsfw, true);
    assert.equal(asked[0].cookie, 'session=abc');
    answer = () => page({ user: true });
    r = await call(routes, 'GET /ct-validate');
    assert.deepEqual([r.body.valid, r.body.hasNsfw], [true, false]);
});

test('a session the site no longer knows is a definite no', async () => {
    await signIn();
    answer = () => page({ user: false });
    const r = await call(routes, 'GET /ct-validate');
    assert.deepEqual([r.body.valid, r.body.definitive], [false, true]);
    assert.equal((await call(routes, 'GET /ct-session')).body.active, false);
});

test('an answer that is not the page data judges nothing and keeps the session', async () => {
    for (const bad of [() => new Response('<html>maintenance</html>'), () => new Response('gone', { status: 404 }), () => new Response('{"type":"data","nodes":[]}')]) {
        await signIn();
        answer = bad;
        const r = await call(routes, 'GET /ct-validate');
        assert.deepEqual([r.body.valid, r.body.transient], [false, true]);
        assert.equal((await call(routes, 'GET /ct-session')).body.active, true);
    }
});
