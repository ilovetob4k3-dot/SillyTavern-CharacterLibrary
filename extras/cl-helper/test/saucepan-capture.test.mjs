// /saucepan-capture against a faked Saucepan and a faked capture Worker: the temporary provider and
// chat must never outlive the run unnoticed (audit I4), and a capture must not block JanitorAI (M9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { call, copyPlugin, loadPluginFrom, tempDir } from './helpers/plugin-harness.mjs';

const DATA = tempDir('cl-helper-data-');
globalThis.DATA_ROOT = DATA;
const PENDING = join(DATA, '_cl-helper', 'saucepan-pending.json');
const PREFIX = 'Character Library capture (temporary)';

// ---- fake Saucepan + Worker ------------------------------------------------------------------
let sp;
function freshSaucepan() {
    sp = {
        configs: [], chats: new Set(), log: [], nextId: 1, createdNames: [], createdKeys: [],
        oldWorker: false,        // a Worker from before per-run keys: /v1/models refuses them
        createAnswer: null,      // (body) => response JSON for the provider create
        failChatDelete: false,
        hideFromList: false,
        generateGate: null,      // a promise generate waits on
        captures: new Map(),     // captureId -> [{ body }]
        chatDeleteGate: null,    // a promise chat deletes wait on
        listGateOnce: null,      // a promise the next provider listing waits on
    };
}
freshSaucepan();
const card = (user) => ({ model: 'capture', messages: [
    { role: 'system', content: `.\n\n[ Roleplay Card ]\nAria guards the keep.\n\n[ Lore ]\n[Keep]:\nA fortress.\n` },
    { role: 'assistant', content: 'Hello.' }, { role: 'user', content: user },
] });
const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    if (u.host === 'saucepan.ai') {
        sp.log.push(`${method} ${u.pathname}${body?.config_id ? ' ' + body.config_id : ''}${body?.chat_id && method === 'DELETE' ? ' ' + body.chat_id : ''}`);
        if (u.pathname.startsWith('/api/v2/companions/')) return ok({ companion: { name: 'Aria', external_model_policy: 'custom_and_vetted', starting_scenarios: [] } });
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'GET' && sp.listGateOnce) {
            const gate = sp.listGateOnce; sp.listGateOnce = null; await gate;
        }
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'GET') return ok(sp.hideFromList ? [] : sp.configs.map(c => ({ ...c })));
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'POST') {
            const c = { config_id: `cfg${sp.nextId++}`, config_name: body.config_name, api_key: body.api_key };
            sp.createdNames.push(body.config_name);
            sp.createdKeys.push(body.api_key);
            sp.configs.push(c);
            return ok(sp.createAnswer ? sp.createAnswer(c) : { config_id: c.config_id });
        }
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'DELETE') {
            const i = sp.configs.findIndex(c => c.config_id === body.config_id);
            if (i < 0) return ok({ detail: 'not found' }, 404);
            sp.configs.splice(i, 1);
            return ok({ ok: true });
        }
        if (u.pathname === '/api/v1/core/create-chat') { const id = `chat${sp.nextId++}`; sp.chats.add(id); return ok({ chat_id: id }); }
        if (u.pathname === '/api/v1/chat' && method === 'DELETE') {
            if (sp.chatDeleteGate) await sp.chatDeleteGate;
            if (sp.failChatDelete) return ok({ detail: 'server error' }, 500);
            if (!sp.chats.delete(body.chat_id)) return ok({ detail: 'not found' }, 404);
            return ok({ ok: true });
        }
        if (u.pathname === '/api/v2/chat/generate') {
            if (sp.generateGate) await sp.generateGate;
            const cfg = sp.configs.find(c => c.config_id === body.generation_config.openaiprovider.config_id);
            const captureId = cfg.api_key.split('.').pop();
            if (!sp.captures.has(captureId)) sp.captures.set(captureId, []);
            sp.captures.get(captureId).push({ body: JSON.stringify(card(body.content)) });
            return ok({ generation_id: 'g1', estimated_wait_seconds: 0 });
        }
        if (u.pathname.includes('/poll')) return ok({ status: 'completed' });
        return ok({ detail: `unfaked ${u.pathname}` }, 500);
    }
    if (u.host === 'cap.example') {
        if (u.pathname === '/v1/models') {
            sp.log.push('worker GET /v1/models');
            const [given, id] = String(opts.headers?.Authorization || '').replace(/^Bearer /, '').split('.');
            const good = sp.oldWorker ? given === 'capturekey1' : given === createHmac('sha256', 'capturekey1').update(id || '').digest('base64url');
            return ok(good ? { object: 'list', data: [] } : { error: { message: 'Invalid API key' } }, good ? 200 : 401);
        }
        const id = u.pathname.split('/').pop();
        if (method === 'DELETE') { sp.log.push(`worker DELETE ${id}`); sp.captures.delete(id); return ok({}); }
        return ok({ captures: sp.captures.get(id) || [] });
    }
    throw new Error(`unexpected fetch ${url}`);
};

const { routes } = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
await call(routes, 'POST /saucepan-set-token', { body: { token: 'tok' } });
const capture = (extra = {}) => call(routes, 'POST /saucepan-capture', {
    body: { companionId: 'abcdef12', endpoint: 'https://cap.example', captureKey: 'capturekey1', readKey: 'readkey123', ...extra },
});
const settle = () => new Promise(r => setTimeout(r, 30));

test('each run uses a provider name of its own, deleted before the route answers', async () => {
    freshSaucepan();
    const a = await capture();
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.ok, true);
    assert.deepEqual(sp.configs, [], 'provider left behind');
    assert.deepEqual([...sp.chats], [], 'chat left behind');
    assert.equal(a.body.cleanupFailed, undefined);
    const b = await capture();
    assert.equal(b.status, 200);
    assert.equal(sp.createdNames.length, 2);
    assert.ok(sp.createdNames.every(n => n.startsWith(PREFIX + ' ')), sp.createdNames.join(' | '));
    assert.notEqual(sp.createdNames[0], sp.createdNames[1]);
});

test('a temporary provider this cl-helper has no record of is swept once it is 20 minutes old; the user\'s own providers never are', async () => {
    freshSaucepan();
    sp.configs.push({ config_id: 'old1', config_name: PREFIX }, { config_id: 'old2', config_name: `${PREFIX} 1a2b3c` },
        { config_id: 'mine', config_name: 'My own provider' });
    // It may be another device's capture in flight, so the first sight of it only notes it.
    const r = await capture();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sp.configs.map(c => c.config_id), ['old1', 'old2', 'mine']);
    const realNow = Date.now;
    Date.now = () => realNow() + 21 * 60 * 1000;
    try {
        sp.log.length = 0;
        const later = await capture();
        assert.equal(later.status, 200, JSON.stringify(later.body));
    } finally { Date.now = realNow; }
    assert.deepEqual(sp.configs.map(c => c.config_id), ['mine']);
    const del = sp.log.indexOf('DELETE /api/v1/openai_provider/config old1');
    const create = sp.log.findIndex(l => l.startsWith('POST /api/v1/openai_provider/config'));
    assert.ok(del >= 0 && del < create, 'sweep runs before the new provider is made');
});

test('a sweep already running never deletes the provider of a capture that started after it (re-review Minor 6)', async () => {
    freshSaucepan();
    sp.failChatDelete = true;
    await capture();                      // leaves its chat on record, so a sign-in starts a sweep
    sp.failChatDelete = false;
    let releaseList;
    sp.listGateOnce = new Promise(r => { releaseList = r; });
    let releaseGenerate;
    sp.generateGate = new Promise(r => { releaseGenerate = r; });
    await call(routes, 'POST /saucepan-set-token', { body: { token: 'tok' } });   // background sweep, held at its listing
    for (let i = 0; i < 20 && sp.listGateOnce; i++) await settle();
    sp.log.length = 0;
    const running = capture();
    for (let i = 0; i < 40 && !sp.log.some(l => l.startsWith('POST /api/v2/chat/generate')); i++) await settle();
    releaseList();
    for (let i = 0; i < 20; i++) await settle();
    const made = sp.createdNames.at(-1);
    const survived = sp.configs.some(c => c.config_name === made);
    releaseGenerate();
    sp.generateGate = null;
    const r = await running;
    assert.ok(survived, 'the background sweep deleted the running capture\'s provider');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sp.configs, []);
});

test('a create answer without an id: the provider is found by its own name and deleted', async () => {
    freshSaucepan();
    sp.createAnswer = () => ({ message: 'created' });
    const r = await capture();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sp.configs, []);
});

test('a provider Saucepan never shows again is reported, kept on disk, and swept once it shows', async () => {
    freshSaucepan();
    sp.createAnswer = () => ({ message: 'created' });
    sp.hideFromList = true;
    const r = await capture();
    assert.equal(r.status, 502);
    assert.equal(r.body.cleanupFailed?.length, 1, JSON.stringify(r.body));
    assert.equal(r.body.cleanupFailed[0].what, 'provider');
    assert.match(r.body.cleanupFailed[0].manual, /Character Library capture \(temporary\)/);
    assert.equal(sp.configs.length, 1);
    assert.ok(JSON.parse(readFileSync(PENDING, 'utf8')).configs.some(c => c.name.startsWith(PREFIX)));
    sp.hideFromList = false;
    sp.createAnswer = null;
    const next = await capture();
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.deepEqual(sp.configs, []);
    assert.deepEqual(JSON.parse(readFileSync(PENDING, 'utf8')).configs, []);
});

test('a chat that would not delete is reported in the response and retried next time', async () => {
    freshSaucepan();
    sp.failChatDelete = true;
    const r = await capture();
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(r.body.cleanupFailed.map(f => f.what), ['chat']);
    assert.equal(sp.chats.size, 1);
    sp.failChatDelete = false;
    await capture();
    assert.equal(sp.chats.size, 0);
});

test('ids of a run that never finished are swept at the next plugin start, once Saucepan is signed in', async () => {
    freshSaucepan();
    sp.chats.add('chatX');
    sp.configs.push({ config_id: 'cfgX', config_name: `${PREFIX} zz` });
    mkdirSync(join(DATA, '_cl-helper'), { recursive: true });
    writeFileSync(PENDING, JSON.stringify({ configs: [{ id: 'cfgX', name: `${PREFIX} zz`, at: Date.now() }], chats: [{ id: 'chatX', at: Date.now() }] }));
    const fresh = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
    await call(fresh.routes, 'POST /saucepan-set-token', { body: { token: 'tok' } });
    for (let i = 0; i < 50 && (sp.chats.size || sp.configs.length); i++) await settle();
    assert.deepEqual([...sp.chats], []);
    assert.deepEqual(sp.configs, []);
    assert.ok(existsSync(PENDING));
    assert.deepEqual(JSON.parse(readFileSync(PENDING, 'utf8')), { configs: [], chats: [] });
});

test('a Saucepan capture in flight does not block a JanitorAI extraction (audit M9)', async () => {
    freshSaucepan();
    let release;
    sp.generateGate = new Promise(r => { release = r; });
    const running = capture({ jobId: 'spcap_1' });
    for (let i = 0; i < 50 && !sp.log.some(l => l.startsWith('POST /api/v2/chat/generate')); i++) await settle();
    const j = await call(routes, 'POST /janitorai-lore-capture', {
        body: { characterId: '11111111-2222-3333-4444-555555555555', jobId: 'lore_1', endpoint: 'http://127.0.0.1:9' },
    });
    assert.notEqual(j.status, 409, JSON.stringify(j.body));
    release();
    sp.generateGate = null;
    assert.equal((await running).status, 200);
});

test('the capture endpoint must be a public internet host (audit M11)', async () => {
    const { captureEndpointProblem } = await import('../index.js');
    const none = async () => { throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); };
    for (const url of ['https://localhost/x', 'https://192.168.1.5', 'https://10.0.0.1:8443', 'https://127.0.0.1',
        'https://[::1]/', 'https://[fd00::5]/', 'https://169.254.1.1', 'https://100.64.0.9', 'https://nas',
        'https://printer.local', 'https://router.lan', 'https://box.home.arpa', 'https://[::ffff:192.168.0.1]']) {
        assert.match(await captureEndpointProblem(url, none), /public|internet/i, url);
    }
    // A name that resolves to a private address is refused too.
    const lan = async () => [{ address: '192.168.0.20', family: 4 }];
    assert.match(await captureEndpointProblem('https://my-nas.example.org', lan), /public|internet/i);
    const mixed = async () => [{ address: '104.16.1.1', family: 4 }, { address: '10.1.2.3', family: 4 }];
    assert.match(await captureEndpointProblem('https://split.example.org', mixed), /public|internet/i);
    // A public Worker is fine; a lookup that fails is left to the request itself.
    const pub = async () => [{ address: '104.21.3.4', family: 4 }, { address: '2606:4700::6810:1', family: 6 }];
    assert.equal(await captureEndpointProblem('https://cl-capture.someone.workers.dev', pub), '');
    assert.equal(await captureEndpointProblem('https://cap.example', none), '');
    assert.match(await captureEndpointProblem('http://cap.example', none), /https/);
});

test('a capture endpoint that redirects is not followed', async () => {
    freshSaucepan();
    const prev = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, opts = {}) => {
        if (String(url).startsWith('https://cap.example/')) {
            seen.push(opts.redirect);
            if (opts.redirect !== 'manual') return new Response('', { status: 302, headers: { location: 'https://10.0.0.1/' } });
            return new Response('', { status: 302, headers: { location: 'https://10.0.0.1/' } });
        }
        return prev(url, opts);
    };
    try {
        const r = await capture();
        assert.ok(seen.length > 0, 'the endpoint was never read');
        assert.ok(seen.every(v => v === 'manual'), `redirect modes: ${seen.join(',')}`);
        assert.notEqual(r.body.ok, true);
    } finally { globalThis.fetch = prev; }
});

test('each run\'s provider gets a key for that run alone, never the capture secret', async () => {
    freshSaucepan();
    const r = await capture();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [given, id] = sp.createdKeys.at(-1).split('.');
    assert.notEqual(given, 'capturekey1');
    assert.equal(given, createHmac('sha256', 'capturekey1').update(id).digest('base64url'));
    assert.ok(!JSON.stringify(sp.createdKeys).includes('capturekey1'));
});

test('a Worker from before per-run keys still gets the capture secret, so captures keep working until it is redeployed', async () => {
    freshSaucepan();
    sp.oldWorker = true;
    const r = await capture();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(sp.createdKeys.at(-1).split('.')[0], 'capturekey1');
    assert.ok(r.body.steps.some(s => /older capture Worker/i.test(s)), r.body.steps.join(' | '));
});
