// Capture & import from the Saucepan preview: both notice buttons stay off while either runs, the
// capture shows its progress, and closing the card cancels it. Drives the real view and provider;
// cl-helper and Saucepan are faked at the request boundary.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({
    saucepanToken: 'tok',
    saucepanCaptureLink: 'https://capture.example.workers.dev/#capture=c&read=r',
    disabledProviders: [],
});
const { CoreAPI, routes, calls, saved, dom } = env;
const provider = (await import('../modules/providers/saucepan/saucepan-provider.js')).default;
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
await env.initProvider(provider);
view.provider = { id: 'saucepan', name: 'Saucepan' };
CoreAPI.getProvider = () => provider;

const ID = '1a2b3c4d-0000-4000-8000-00000000abcd';
const companion = {
    id: ID, name: 'Mira', display_name: 'Mira', open_definition: false, providers_profile: 'custom_and_vetted',
    author_handle: 'maker', author_id: 'u9', tags: [], starting_scenarios_fragments: [],
    image: { highres_url: 'https://saucepan.ai/cdn/mira.png' },
};
routes.set(`/api/v2/companions/${ID}`, () => json({ companion }));
routes.set('/api/v1/companion/definition', () => json({ sections: [] }));
routes.set('/api/v1/search', () => json({ companions: [], total_count: 0 }));
routes.set('/saucepan-me', () => json({}));
let phase = { phase: 'send', chars: 1 };
routes.set('/janitorai-recover-progress', () => json(phase));
/** The capture: pending until the test finishes it, rejected when its request is aborted. */
let job;
routes.set('/saucepan-capture', (body, opts) => new Promise((resolve, reject) => {
    job.requests.push({ body, signal: opts?.signal });
    job.finish = resolve;
    opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
}));

const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 15)); } return false; };
const notice = () => dom.el('saucepanCharDescription');
const captureBtn = () => notice().querySelector('[data-notice-action="capture"]');
const partialBtn = () => notice().querySelector('[data-notice-action="partial"]');

dom.absent('saucepanSheetTop'); // the saved-search strip is not under test here
view.activate(dom.el('onlineView'), { domRecreated: true });

async function openLocked() {
    view.openPreview({ id: ID, _companion: companion });
    assert.ok(await until(() => !!captureBtn()), `no capture button: ${notice().innerHTML.slice(0, 200)}`);
}

beforeEach(async () => {
    view.closePreview();
    await new Promise(r => setTimeout(r, 40));
    job = { requests: [], finish: null };
    calls.length = 0;
    saved.length = 0;
    dom.toasts.length = 0;
});

test('while Capture & import runs, Import anyway is off too (and the other way round)', async () => {
    await openLocked();
    const cap = captureBtn();
    const part = partialBtn();
    cap.click();
    assert.ok(await until(() => job.requests.length === 1));
    assert.equal(cap.disabled, true);
    assert.equal(part.disabled, true, 'Import anyway stays live during a capture');
    part.dispatch('click'); // a tap that gets past the disabled state
    await new Promise(r => setTimeout(r, 60));
    assert.equal(saved.length, 0, 'a second, partial card was imported beside the capture');
});

test('the capture shows its progress on the button', async () => {
    await openLocked();
    const cap = captureBtn();
    cap.click();
    assert.ok(await until(() => job.requests.length === 1));
    assert.ok(await until(() => /message 2/.test(cap.innerHTML), 4000), cap.innerHTML);
});

test('closing the card cancels the capture, on cl-helper too, and imports nothing', async () => {
    await openLocked();
    captureBtn().click();
    assert.ok(await until(() => job.requests.length === 1));
    const { body, signal } = job.requests[0];
    assert.ok(signal, 'the capture request carries an abort signal');
    view.closePreview();
    assert.equal(signal.aborted, true);
    assert.ok(await until(() => calls.some(c => c.url.includes('/janitorai-recover-cancel') && c.body?.jobId === body.jobId)));
    await new Promise(r => setTimeout(r, 60));
    assert.equal(saved.length, 0);
    assert.ok(!dom.toasts.some(([t]) => t === 'error'), JSON.stringify(dom.toasts));
});

test('a finished capture imports, and the buttons come back if it fails', async () => {
    await openLocked();
    captureBtn().click();
    assert.ok(await until(() => job.requests.length === 1));
    job.finish(json({ ok: false, error: 'Saucepan said no' }, 502));
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'error' && /Saucepan said no/.test(m))), JSON.stringify(dom.toasts));
    assert.ok(await until(() => !captureBtn().disabled && !partialBtn().disabled), 'buttons stayed off');
});
