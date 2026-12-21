// cl-capture: an OpenAI-compatible endpoint that records what a chat site sends to "the model".
//
// Character Library points a temporary custom provider on Saucepan at this Worker. Saucepan's
// servers then POST the fully assembled prompt here; the Worker keeps it for 15 minutes under the
// capture id and answers with a one-word reply. Character Library reads it back with a separate key.
//
//   POST /v1/chat/completions   Authorization: Bearer <CAPTURE_SECRET>.<captureId>
//   GET  /v1/models             same auth (some sites list models when testing a provider)
//   GET  /captures/<captureId>  Authorization: Bearer <READ_SECRET>   (?clear=1 deletes after reading)
//   DELETE /captures/<captureId>
//
// Test inbox, for setting a provider up by hand in a site's own UI without a secret in its key
// field: POST /t/<inboxId>/v1/chat/completions takes any API key; the unguessable inbox id is
// the capability. Its requests are read as /captures/t_<inboxId> (READ_SECRET) and kept 24 hours.
//
// Captures live in a Durable Object per capture id: strongly consistent, so a read right after
// the site's request sees it (KV can lag up to a minute between locations).

import { DurableObject } from 'cloudflare:workers';

const TTL_MS = 15 * 60 * 1000;
const INBOX_TTL_MS = 24 * 60 * 60 * 1000;
const INBOX_RE = /^\/t\/([A-Za-z0-9_-]{24,48})(\/.*)?$/;
const MAX_BODY = 8 * 1024 * 1024;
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
                path: url.searchParams.get('path') || '',
                headers: url.searchParams.get('headers') || '',
                body: await request.text(),
            });
            await this.ctx.storage.put('n', n + 1);
            await this.ctx.storage.setAlarm(Date.now() + (Number(url.searchParams.get('ttl')) || TTL_MS));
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

function captureAuth(request, env) {
    const key = bearer(request);
    const dot = key.lastIndexOf('.');
    if (dot < 0) return null;
    const secret = key.slice(0, dot);
    const id = key.slice(dot + 1);
    if (!env.CAPTURE_SECRET || !same(secret, env.CAPTURE_SECRET) || !ID_RE.test(id)) return null;
    return id;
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

        const inbox = INBOX_RE.exec(path);
        if (inbox) {
            const rest = inbox[2] || '';
            if (rest.endsWith('/models') && request.method === 'GET') {
                return Response.json({ object: 'list', data: [{ id: 'capture', object: 'model', owned_by: 'cl-capture' }] });
            }
            if (request.method !== 'POST') return openaiError(405, 'POST only');
            const body = await request.text();
            if (body.length > MAX_BODY) return openaiError(413, 'Request too large');
            // Header names and lengths only: never the key itself.
            const headers = [...request.headers].map(([k, v]) => `${k}:${k === 'authorization' ? `[${v.length}]` : v.slice(0, 120)}`).join('\n');
            const box = env.BOX.get(env.BOX.idFromName(`t_${inbox[1]}`));
            const q = `path=${encodeURIComponent(url.pathname)}&ttl=${INBOX_TTL_MS}&headers=${encodeURIComponent(headers)}`;
            const stored = await box.fetch(`https://box/?${q}`, { method: 'PUT', body });
            if (!stored.ok) return openaiError(429, 'Inbox full');
            let parsed = null;
            try { parsed = JSON.parse(body); } catch { /* still captured */ }
            return reply(String(parsed?.model || 'capture'), parsed?.stream === true);
        }

        if (path.endsWith('/chat/completions') && request.method === 'POST') {
            const id = captureAuth(request, env);
            if (!id) return openaiError(401, 'Invalid API key');
            const len = Number(request.headers.get('content-length') || 0);
            if (len > MAX_BODY) return openaiError(413, 'Request too large');
            const body = await request.text();
            if (body.length > MAX_BODY) return openaiError(413, 'Request too large');
            const box = env.BOX.get(env.BOX.idFromName(id));
            const stored = await box.fetch(`https://box/?path=${encodeURIComponent(url.pathname)}`, { method: 'PUT', body });
            if (!stored.ok) return openaiError(429, 'Capture limit reached for this key');
            let parsed = null;
            try { parsed = JSON.parse(body); } catch { /* still captured */ }
            return reply(String(parsed?.model || 'capture'), parsed?.stream === true);
        }

        if (path.endsWith('/models') && request.method === 'GET') {
            if (!captureAuth(request, env)) return openaiError(401, 'Invalid API key');
            return Response.json({ object: 'list', data: [{ id: 'capture', object: 'model', owned_by: 'cl-capture' }] });
        }

        const m = /^\/captures\/((?:t_)?[A-Za-z0-9_-]{16,64})$/.exec(path);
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
