// cl-capture: an OpenAI-compatible endpoint that records what a chat site sends to "the model".
//
// Character Library points a temporary custom provider on Saucepan at this Worker. Saucepan's
// servers then POST the fully assembled prompt here; the Worker keeps it for 15 minutes under the
// capture id and answers with a one-word reply. Character Library reads it back with a separate key.
//
//   POST /v1/chat/completions   Authorization: Bearer <runKey>.<captureId>
//   GET  /v1/models             same auth (some sites list models when testing a provider)
//
// runKey is base64url(HMAC-SHA256(CAPTURE_SECRET, captureId)): the site only ever holds a key for
// one capture id, never CAPTURE_SECRET itself. The older form, CAPTURE_SECRET itself as runKey, is
// still accepted so a cl-helper that has not updated yet keeps working.
//   GET  /captures/<captureId>  Authorization: Bearer <READ_SECRET>   (?clear=1 deletes after reading)
//   DELETE /captures/<captureId>
//
// Captures live in a Durable Object per capture id: strongly consistent, so a read right after
// the site's request sees it (KV can lag up to a minute between locations).

import { DurableObject } from 'cloudflare:workers';

const TTL_MS = 15 * 60 * 1000;
// In bytes. A Durable Object value and its key may not pass 8 MB together, and a capture also
// stores its path and time, so the body stops well short of that.
const MAX_BODY = 7 * 1024 * 1024;
const MAX_CAPTURES = 20;
const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

export class CaptureBox extends DurableObject {
    async fetch(request) {
        const url = new URL(request.url);
        if (request.method === 'PUT') {
            const n = (await this.ctx.storage.get('n')) || 0;
            if (n >= MAX_CAPTURES) return new Response('full', { status: 429 });
            await this.ctx.storage.put(`c${n}`, {
                at: Date.now(),
                path: (url.searchParams.get('path') || '').slice(0, 200),
                body: await request.text(),
            });
            await this.ctx.storage.put('n', n + 1);
            // Set once, at the first capture: everything under this id goes 15 minutes after it.
            if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + TTL_MS);
            return new Response('ok');
        }
        if (request.method === 'GET') {
            const n = (await this.ctx.storage.get('n')) || 0;
            const captures = [];
            for (let i = 0; i < n; i++) {
                const c = await this.ctx.storage.get(`c${i}`);
                if (c) captures.push(c);
            }
            if (url.searchParams.get('clear') === '1') await this.ctx.storage.deleteAll();
            return Response.json({ captures });
        }
        if (request.method === 'DELETE') {
            await this.ctx.storage.deleteAll();
            return new Response('ok');
        }
        return new Response('method', { status: 405 });
    }

    async alarm() {
        await this.ctx.storage.deleteAll();
    }
}

function same(a, b) {
    const x = new TextEncoder().encode(String(a || ''));
    const y = new TextEncoder().encode(String(b || ''));
    if (x.length !== y.length) return false;
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
    return diff === 0;
}

const bearer = (request) => (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();

const openaiError = (status, message) => Response.json({ error: { message, type: 'invalid_request_error' } }, { status });

async function runKey(secret, id) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id)));
    let bin = '';
    for (const b of mac) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The capture id the key is good for, or null. */
async function captureAuth(request, env) {
    const key = bearer(request);
    const dot = key.lastIndexOf('.');
    if (dot < 0 || !env.CAPTURE_SECRET) return null;
    const given = key.slice(0, dot);
    const id = key.slice(dot + 1);
    if (!ID_RE.test(id)) return null;
    if (same(given, await runKey(env.CAPTURE_SECRET, id)) || same(given, env.CAPTURE_SECRET)) return id;
    return null;
}

/** The request body as bytes, or null once it passes `max` bytes (reading stops there). */
async function readCapped(request, max) {
    if (!request.body) return new Uint8Array(0);
    const reader = request.body.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { await reader.cancel().catch(() => {}); return null; }
        parts.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.byteLength; }
    return out;
}

function reply(model, stream) {
    const id = `chatcmpl-capture-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);
    const text = '(captured)';
    if (!stream) {
        return Response.json({
            id, object: 'chat.completion', created, model,
            choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 0, completion_tokens: 1, total_tokens: 1 },
        });
    }
    const chunk = (delta, finish) => `data: ${JSON.stringify({
        id, object: 'chat.completion.chunk', created, model,
        choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
    const body = chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, '');

        if (path.endsWith('/chat/completions') && request.method === 'POST') {
            const id = await captureAuth(request, env);
            if (!id) return openaiError(401, 'Invalid API key');
            const len = Number(request.headers.get('content-length') || 0);
            if (len > MAX_BODY) return openaiError(413, 'Request too large');
            const bytes = await readCapped(request, MAX_BODY);
            if (!bytes) return openaiError(413, 'Request too large');
            const body = new TextDecoder().decode(bytes);
            const box = env.BOX.get(env.BOX.idFromName(id));
            const stored = await box.fetch(`https://box/?path=${encodeURIComponent(url.pathname)}`, { method: 'PUT', body });
            if (!stored.ok) return openaiError(429, 'Capture limit reached for this key');
            let parsed = null;
            try { parsed = JSON.parse(body); } catch { /* still captured */ }
            return reply(String(parsed?.model || 'capture'), parsed?.stream === true);
        }

        if (path.endsWith('/models') && request.method === 'GET') {
            if (!(await captureAuth(request, env))) return openaiError(401, 'Invalid API key');
            return Response.json({ object: 'list', data: [{ id: 'capture', object: 'model', owned_by: 'cl-capture' }] });
        }

        const m = /^\/captures\/([A-Za-z0-9_-]{16,64})$/.exec(path);
        if (m) {
            if (!env.READ_SECRET || !same(bearer(request), env.READ_SECRET)) return new Response('unauthorized', { status: 401 });
            const box = env.BOX.get(env.BOX.idFromName(m[1]));
            if (request.method === 'GET') return box.fetch(`https://box/${url.search}`, { method: 'GET' });
            if (request.method === 'DELETE') return box.fetch('https://box/', { method: 'DELETE' });
            return new Response('method', { status: 405 });
        }

        return new Response('not found', { status: 404 });
    },
};
