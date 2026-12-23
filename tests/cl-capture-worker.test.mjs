// extras/cl-capture/worker.js, run in node with its Durable Object binding faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = readFileSync(new URL('../extras/cl-capture/worker.js', import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'cl-capture-'));
writeFileSync(join(dir, 'worker.mjs'), src.replace("from 'cloudflare:workers'", "from './stub.mjs'"));
writeFileSync(join(dir, 'stub.mjs'), 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n');
const worker = (await import(pathToFileURL(join(dir, 'worker.mjs')).href)).default;

function env() {
    const boxes = [];
    return {
        boxes,
        CAPTURE_SECRET: 'capture-secret-xyz',
        READ_SECRET: 'read-secret-xyz',
        BOX: {
            idFromName: (name) => name,
            get: (name) => ({ fetch: async (url, init) => { boxes.push({ name, url: String(url), method: init?.method }); return new Response('ok'); } }),
        },
    };
}

test('the unauthenticated test inbox is gone: nothing is stored (audit I5)', async () => {
    const e = env();
    const id = 'A'.repeat(32);
    const post = await worker.fetch(new Request(`https://w.example/t/${id}/v1/chat/completions`, {
        method: 'POST', headers: { Authorization: 'Bearer anything' }, body: '{"model":"m","messages":[]}',
    }), e);
    // Falls through to the ordinary routes, which want the capture secret.
    assert.equal(post.status, 401);
    const models = await worker.fetch(new Request(`https://w.example/t/${id}/v1/models`), e);
    assert.equal(models.status, 401);
    assert.deepEqual(e.boxes, []);
    assert.doesNotMatch(src, /\/t\/<inboxId>|INBOX/);
});

test('a capture with the capture secret is still stored and answered', async () => {
    const e = env();
    const r = await worker.fetch(new Request('https://w.example/v1/chat/completions', {
        method: 'POST', headers: { Authorization: 'Bearer capture-secret-xyz.abcdefghijklmnop1234' }, body: '{"model":"m","messages":[]}',
    }), e);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).choices[0].message.content, '(captured)');
    assert.deepEqual(e.boxes.map(b => [b.name, b.method]), [['abcdefghijklmnop1234', 'PUT']]);
    const bad = await worker.fetch(new Request('https://w.example/v1/chat/completions', {
        method: 'POST', headers: { Authorization: 'Bearer wrong.abcdefghijklmnop1234' }, body: '{}',
    }), e);
    assert.equal(bad.status, 401);
});
