// cl-capture against a fake Durable Object namespace. Run: node --import ./test/loader.mjs --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker, { CaptureBox } from '../worker.js';

function fakeStorage() {
    const data = new Map();
    let alarm = null;
    const alarmSets = [];
    return {
        data, alarmSets, get alarm() { return alarm; },
        async get(k) { return data.get(k); },
        async put(k, v) {
            const bytes = Buffer.byteLength(k) + Buffer.byteLength(JSON.stringify(v));
            if (bytes > 8 * 1024 * 1024) throw new RangeError('key and value combined exceed 8 MB');
            data.set(k, structuredClone(v));
        },
        async deleteAll() { data.clear(); alarm = null; },
        async getAlarm() { return alarm; },
        async setAlarm(t) { alarm = t; alarmSets.push(t); },
    };
}

function fakeEnv() {
    const boxes = new Map();
    return {
        CAPTURE_SECRET: 'capture-secret-0123456789', READ_SECRET: 'read-secret-0123456789',
        boxes,
        BOX: {
            idFromName: (n) => n,
            get: (id) => {
                if (!boxes.has(id)) boxes.set(id, new CaptureBox({ storage: fakeStorage() }, {}));
                const box = boxes.get(id);
                return { fetch: (url, init) => box.fetch(new Request(url, init)) };
            },
        },
    };
}

const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const runKey = (secret, id) => createHmac('sha256', secret).update(id).digest('base64url');
const post = (env, key, body) => worker.fetch(new Request('https://w.example/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body,
}), env);

test('a per-run key (HMAC of the capture secret and the id) stores under that id only', async () => {
    const env = fakeEnv();
    const ok = await post(env, `${runKey(env.CAPTURE_SECRET, ID)}.${ID}`, JSON.stringify({ model: 'm', messages: [] }));
    assert.equal(ok.status, 200);
    assert.equal(env.boxes.get(ID).ctx.storage.data.get('n'), 1);
    // The same key cannot write to another id.
    const other = 'ZyXwVuTsRqPoNmLkJiHgFe';
    const bad = await post(env, `${runKey(env.CAPTURE_SECRET, ID)}.${other}`, '{}');
    assert.equal(bad.status, 401);
    // Nor can a key made with another secret.
    assert.equal((await post(env, `${runKey('wrong', ID)}.${ID}`, '{}')).status, 401);
});

test('the old form (the capture secret itself) still works, for a cl-helper not updated yet', async () => {
    const env = fakeEnv();
    assert.equal((await post(env, `${env.CAPTURE_SECRET}.${ID}`, '{}')).status, 200);
});

test('/v1/models answers a per-run key, so cl-helper can tell this Worker takes them', async () => {
    const env = fakeEnv();
    const r = await worker.fetch(new Request('https://w.example/v1/models', { headers: { authorization: `Bearer ${runKey(env.CAPTURE_SECRET, ID)}.${ID}` } }), env);
    assert.equal(r.status, 200);
});

test('sizes are bytes: a multibyte body over the limit gets 413, not a storage error', async () => {
    const env = fakeEnv();
    const key = `${runKey(env.CAPTURE_SECRET, ID)}.${ID}`;
    const big = '界'.repeat(2.6 * 1024 * 1024);   // about 7.8 MB as UTF-8, 2.6 M characters
    const r = await post(env, key, big);
    assert.equal(r.status, 413);
    assert.equal(env.boxes.get(ID)?.ctx.storage.data.get('n') ?? 0, 0);
    const fits = await post(env, key, 'x'.repeat(6 * 1024 * 1024));
    assert.equal(fits.status, 200);
});

test('a declared size over the limit is refused before the body is read', async () => {
    const env = fakeEnv();
    const body = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(10)); c.close(); } });
    const r = await worker.fetch(new Request('https://w.example/v1/chat/completions', {
        method: 'POST', body, duplex: 'half',
        headers: { authorization: `Bearer ${runKey(env.CAPTURE_SECRET, ID)}.${ID}`, 'content-length': String(64 * 1024 * 1024) },
    }), env);
    assert.equal(r.status, 413);
    assert.equal(env.boxes.size, 0, 'nothing may be stored');
});

test('captures expire 15 minutes after the first write; later writes do not push it out', async () => {
    const env = fakeEnv();
    const key = `${runKey(env.CAPTURE_SECRET, ID)}.${ID}`;
    await post(env, key, '{}');
    await post(env, key, '{}');
    await post(env, key, '{}');
    const st = env.boxes.get(ID).ctx.storage;
    assert.equal(st.alarmSets.length, 1);
    assert.ok(Math.abs(st.alarm - (Date.now() + 15 * 60 * 1000)) < 5000);
});

test('a write cannot choose its own expiry', async () => {
    const env = fakeEnv();
    const box = env.BOX.get('x'.repeat(20));
    await box.fetch('https://box/?ttl=999999999', { method: 'PUT', body: '{}' });
    const st = env.boxes.get('x'.repeat(20)).ctx.storage;
    assert.ok(st.alarm <= Date.now() + 15 * 60 * 1000 + 1000);
});

test('reading needs the read secret', async () => {
    const env = fakeEnv();
    await post(env, `${runKey(env.CAPTURE_SECRET, ID)}.${ID}`, '{"a":1}');
    const no = await worker.fetch(new Request(`https://w.example/captures/${ID}`, { headers: { authorization: `Bearer ${env.CAPTURE_SECRET}` } }), env);
    assert.equal(no.status, 401);
    const yes = await worker.fetch(new Request(`https://w.example/captures/${ID}`, { headers: { authorization: `Bearer ${env.READ_SECRET}` } }), env);
    assert.equal(yes.status, 200);
    assert.equal((await yes.json()).captures.length, 1);
});
