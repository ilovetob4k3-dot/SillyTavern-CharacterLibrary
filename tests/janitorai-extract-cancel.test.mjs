// extractViaBrowser (hidden-definition recovery) sends a job id, and closing the card (aborting its
// signal) tells cl-helper to stop that run, as lore capture does. cl-helper is faked at window.apiRequest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv();
const provider = (await import('../modules/providers/janitorai/janitorai-provider.js')).default;
await env.initProvider(provider);
const { extractViaBrowser } = await import('../modules/providers/janitorai/janitorai-api.js');

test('an aborted hidden-definition extraction posts a cancel for its own job id (re-review Minor 2)', async () => {
    env.calls.length = 0;
    // The extraction answers only when its request is aborted, the way a long run would.
    env.routes.set('/janitorai-extract', (_body, opts) => new Promise((_, reject) => {
        opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    env.routes.set('/janitorai-recover-cancel', () => json({ ok: true, running: true }));
    const ac = new AbortController();
    const run = extractViaBrowser('11111111-2222-3333-4444-555555555555', '', { signal: ac.signal });
    await new Promise(r => setTimeout(r, 10));
    const sent = env.calls.find(c => c.url.includes('/janitorai-extract'));
    assert.ok(sent?.body?.jobId, JSON.stringify(sent?.body));
    ac.abort();
    await assert.rejects(run, (e) => e.cancelled === true);
    const cancel = env.calls.find(c => c.url.includes('/janitorai-recover-cancel'));
    assert.deepEqual(cancel?.body, { jobId: sent.body.jobId });
});

test('a finished extraction posts no cancel', async () => {
    env.calls.length = 0;
    env.routes.set('/janitorai-extract', () => json({ ok: true, detail: {}, definition: 'x', extracted: true }));
    const ac = new AbortController();
    await extractViaBrowser('11111111-2222-3333-4444-555555555555', '', { signal: ac.signal });
    ac.abort();
    assert.equal(env.calls.filter(c => c.url.includes('/janitorai-recover-cancel')).length, 0);
});
