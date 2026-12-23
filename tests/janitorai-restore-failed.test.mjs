// cl-helper 1.14 answers `restoreFailed` when a JanitorAI capture could not put the user's account back
// (API source, proxy preset, context length...). CL must tell the user what to put back by hand,
// whether the capture itself worked or not. cl-helper is faked at window.apiRequest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv();
const provider = (await import('../modules/providers/janitorai/janitorai-provider.js')).default;
await env.initProvider(provider);
// CoreAPI.showToast hands toasts to CL's window.showToast (app/library.js); record them like the env does.
window.showToast = (message, type = 'info') => { env.toasts.push([type, String(message)]); };
const { captureLoreViaBrowser } = await import('../modules/providers/janitorai/janitorai-api.js');

const STEP = 'In JanitorAI, open API settings: switch the API back to "janitor", and set the context length back to 8000.';
const restoreFailed = { failed: ['settings'], manual: [STEP], willRetry: true };
const warned = () => env.toasts.filter(([type, msg]) => ['warning', 'error'].includes(type) && msg.includes(STEP));

test('a capture that worked but left the account changed tells the user what to put back', async () => {
    env.toasts.length = 0;
    env.routes.set('/janitorai-lore-capture', () => json({ ok: true, lorebook: { text: '', books: [] }, restoreFailed }));
    await captureLoreViaBrowser('11111111-2222-3333-4444-555555555555', '', null, {});
    assert.equal(warned().length, 1, JSON.stringify(env.toasts));
    assert.match(warned()[0][1], /try again on its next run/);
});

test('a capture that failed and left the account changed still tells the user, and still fails', async () => {
    env.toasts.length = 0;
    env.routes.set('/janitorai-lore-capture', () => json({ ok: false, error: 'The trigger send timed out.', restoreFailed }, 502));
    await assert.rejects(captureLoreViaBrowser('11111111-2222-3333-4444-555555555555', '', null, {}), /timed out/);
    assert.equal(warned().length, 1, JSON.stringify(env.toasts));
});
