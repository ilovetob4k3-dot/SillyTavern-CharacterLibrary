// fetchWithProxy behind a SillyTavern login: a request with the site's own Authorization that would
// go through ST's /proxy/ goes through cl-helper's relay instead, the token in X-CL-Auth, so the
// login the browser adds is left alone. Everything else is unchanged.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv({});
const CoreAPI = (await import('../modules/core-api.js')).default;
const utils = await import('../modules/providers/provider-utils.js');

let health;
let seen;
const resp = (status, body, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
beforeEach(() => {
    seen = [];
    health = { ok: true, version: '1.18.0', basicAuth: true };
    utils.resetStLoginCheck();
    globalThis.fetch = async (url, init = {}) => {
        seen.push({ url: String(url), init });
        if (String(url).startsWith('https://')) throw new TypeError('Failed to fetch'); // CORS
        return resp(200, { via: 'st-proxy' });
    };
    CoreAPI.getCSRFToken = () => 'csrf-1';
    CoreAPI.apiRequest = async (url, method = 'GET', data = null, options = {}) => {
        seen.push({ url, method, data, options });
        if (url.endsWith('/health')) return resp(200, health);
        if (url.endsWith('/auth-relay')) return resp(200, { via: 'relay' });
        return resp(404, 'nope', 'text/plain');
    };
});

const wyvern = (n) => `https://api.wyvern.chat/exploreSearch/characters?page=${n}`;

test('behind a login: the site’s token goes through cl-helper, the request as it was', async () => {
    const r = await utils.fetchWithProxy(wyvern(1), { headers: { Accept: 'application/json', Authorization: 'Bearer wy' } });
    assert.deepEqual(await r.json(), { via: 'relay' });
    const call = seen.find(s => String(s.url).endsWith('/auth-relay'));
    assert.deepEqual(call.data, { url: wyvern(1), method: 'GET', headers: { Accept: 'application/json' }, body: null });
    assert.equal(call.options.headers['X-CL-Auth'], 'Bearer wy');
    assert.equal(call.options.headers['X-CSRF-Token'], 'csrf-1');
    assert.equal(seen.some(s => String(s.url).startsWith('/proxy/')), false, 'not through ST’s proxy');
});

test('a form body is sent as text with its type', async () => {
    await utils.fetchWithProxy('https://api.wyvern.chat/x', { method: 'POST', headers: { authorization: 'Bearer wy' }, body: new URLSearchParams({ a: '1' }) });
    const call = seen.find(s => String(s.url).endsWith('/auth-relay'));
    assert.deepEqual([call.data.method, call.data.body, call.data.headers['Content-Type']], ['POST', 'a=1', 'application/x-www-form-urlencoded;charset=UTF-8']);
});

test('the site refusing still reads as the site refusing', async () => {
    CoreAPI.apiRequest = async (url) => url.endsWith('/health') ? resp(200, health) : resp(401, '{"error":"expired"}');
    await assert.rejects(utils.fetchWithProxy(wyvern(2), { headers: { Authorization: 'Bearer old' } }), /401/);
});

test('no login in front of SillyTavern, or no Authorization: ST’s proxy as before', async () => {
    health.basicAuth = false;
    let r = await utils.fetchWithProxy(wyvern(3), { headers: { Authorization: 'Bearer wy' } });
    assert.deepEqual(await r.json(), { via: 'st-proxy' });
    utils.resetStLoginCheck();
    health.basicAuth = true;
    r = await utils.fetchWithProxy(wyvern(4), { headers: { Accept: 'application/json' } });
    assert.deepEqual(await r.json(), { via: 'st-proxy' });
    assert.equal(seen.some(s => String(s.url).endsWith('/auth-relay')), false);
});

test('an older cl-helper without the relay says to update it', async () => {
    health.version = '1.17.0';
    await assert.rejects(utils.fetchWithProxy(wyvern(5), { headers: { Authorization: 'Bearer wy' } }), /Update cl-helper/);
});
