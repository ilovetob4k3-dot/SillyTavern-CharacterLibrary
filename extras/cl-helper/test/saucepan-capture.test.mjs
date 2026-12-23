// /saucepan-capture against a faked Saucepan and a faked capture Worker: the temporary provider and
// chat must never outlive the run unnoticed (audit I4), and a capture must not block JanitorAI (M9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
        configs: [], chats: new Set(), log: [], nextId: 1, createdNames: [],
        createAnswer: null,      // (body) => response JSON for the provider create
        failChatDelete: false,
        hideFromList: false,
        generateGate: null,      // a promise generate waits on
        captures: new Map(),     // captureId -> [{ body }]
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
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'GET') return ok(sp.hideFromList ? [] : sp.configs.map(c => ({ ...c })));
        if (u.pathname === '/api/v1/openai_provider/config' && method === 'POST') {
            const c = { config_id: `cfg${sp.nextId++}`, config_name: body.config_name, api_key: body.api_key };
            sp.createdNames.push(body.config_name);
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

test('leftovers from an earlier run are swept at the start of a capture; the user\'s own providers are not', async () => {
    freshSaucepan();
    sp.configs.push({ config_id: 'old1', config_name: PREFIX }, { config_id: 'old2', config_name: `${PREFIX} 1a2b3c` },
        { config_id: 'mine', config_name: 'My own provider' });
    const r = await capture();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(sp.configs.map(c => c.config_id), ['mine']);
    const del = sp.log.indexOf('DELETE /api/v1/openai_provider/config old1');
    const create = sp.log.findIndex(l => l.startsWith('POST /api/v1/openai_provider/config'));
    assert.ok(del >= 0 && del < create, 'sweep runs before the new provider is made');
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
