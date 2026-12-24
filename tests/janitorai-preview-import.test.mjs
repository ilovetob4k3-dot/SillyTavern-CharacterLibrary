// Importing from the JanitorAI preview: long imports (closed lorebook, hidden definition) show
// progress, closing the card stops them, and a second tap cannot start a second import.
// Drives the real browse view and provider; cl-helper is faked at window.apiRequest.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({});
const { CoreAPI, routes, calls, saved, dom } = env;
const provider = (await import('../modules/providers/janitorai/janitorai-provider.js')).default;
const view = (await import('../modules/providers/janitorai/janitorai-browse.js')).default;
await env.initProvider(provider);
view.provider = provider;
CoreAPI.getProvider = () => provider;
CoreAPI.getLlmSettings = async () => ({ profiles: [], activeSource: 'openai', activeModel: 'm' });
CoreAPI.callLLM = async () => JSON.stringify({ entries: [{ comment: 'Harbour', key: ['harbour'], content: 'The harbour is foggy.' }] });
dom.absent('janitoraiRecoverProgress');

const ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let detail;
const closedLore = () => ({
    id: ID, name: 'Ysolde', personality: 'A smuggler.', first_message: 'Ahoy.', avatar: 'y.png',
    scripts: [{ type: 'lorebook', is_public: false, id: 'p1', title: 'Harbour' }],
});

routes.set('/janitorai-browser-fetch', (body) => json(String(body?.path).includes(`/characters/${ID}`)
    ? { status: 200, body: JSON.stringify(detail) }
    : { status: 200, body: JSON.stringify({ data: [], total: 0 }) }));

/** A long cl-helper job that ends when the test says, or when its request is aborted (after `stopMs`). */
function longJob() {
    const job = { requests: [], stopMs: 0, finish: null };
    job.answer = (body, opts) => new Promise((resolve, reject) => {
        job.requests.push({ body, signal: opts?.signal });
        job.finish = resolve;
        opts?.signal?.addEventListener('abort', () => setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), job.stopMs), { once: true });
    });
    return job;
}
let lore;
let extract;
let phase = 'trigger';
routes.set('/janitorai-lore-capture', (b, o) => lore.answer(b, o));
routes.set('/janitorai-extract', (b, o) => extract.answer(b, o));
routes.set('/janitorai-recover-progress', () => json({ phase, chars: 0 }));

const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 15)); } return false; };
const btn = () => dom.el('janitoraiImportBtn');
const sent = (part) => calls.filter(c => c.url.includes(part));

view.activate(dom.el('onlineView'), { domRecreated: true });

const WAITING = 'The last import of this character is still running or stopping';
/** Opens the card and waits for its details (and, unless `stopping`, for an earlier import to end). */
async function openCard({ stopping = false } = {}) {
    window.openJanitoraiCharPreview({ character_id: ID, name: detail.name });
    const ready = () => btn().title !== 'Waiting for character details' && (stopping || btn().title !== WAITING);
    assert.ok(await until(ready), `the preview never finished loading: ${btn().innerHTML}`);
}

beforeEach(async () => {
    view.closePreview();
    await new Promise(r => setTimeout(r, 60)); // let a cancelled import finish stopping
    calls.length = 0;
    saved.length = 0;
    dom.toasts.length = 0;
    lore = longJob();
    extract = longJob();
    phase = 'trigger';
    detail = closedLore();
});

test('a closed-lorebook import gets a signal, and closing the card cancels it on cl-helper', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => lore.requests.length === 1));
    const { body, signal } = lore.requests[0];
    assert.ok(signal, 'the capture request carries an abort signal');
    view.closePreview();
    assert.equal(signal.aborted, true);
    assert.ok(await until(() => sent('/janitorai-recover-cancel').length === 1), 'cl-helper was not told to stop');
    assert.equal(sent('/janitorai-recover-cancel')[0].body.jobId, body.jobId);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(saved.length, 0, 'a cancelled import saves nothing');
    assert.ok(!dom.toasts.some(([t]) => t === 'error'), `closing is not a failure: ${JSON.stringify(dom.toasts)}`);
});

test('closing the card during a long import says the import stopped (re-review Minor 12)', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => lore.requests.length === 1));
    view.closePreview();
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'info' && /stopped/i.test(m))), JSON.stringify(dom.toasts));
    assert.ok(!dom.toasts.some(([t]) => t === 'error'));
});

test('a closed-lorebook import shows its progress on the card', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => lore.requests.length === 1));
    const bar = () => dom.el('janitoraiRecoverProgress');
    assert.ok(await until(() => !!bar()), 'no progress banner');
    // cl-helper reports the trigger phase on its next poll
    assert.ok(await until(() => /trigger/i.test(bar()?.querySelector('.browse-notice-message')?.textContent || ''), 4000),
        `banner: ${bar()?.querySelector('.browse-notice-message')?.textContent}`);
    assert.match(btn().innerHTML, /lorebook/i);
    assert.equal(btn().disabled, true);
});

test('a second tap cannot start a second import while the first is still stopping', async () => {
    lore.stopMs = 400;
    await openCard();
    btn().click();
    btn().dispatch('click'); // a double tap that gets past the disabled state
    assert.ok(await until(() => lore.requests.length === 1));
    view.closePreview();
    // reopened while the first import is still unwinding
    await openCard({ stopping: true });
    assert.equal(btn().disabled, true, 'Import must stay off until the first run ends');
    btn().dispatch('click');
    await new Promise(r => setTimeout(r, 100));
    assert.equal(lore.requests.length, 1, 'a second capture started');
    // once the first has stopped, the card can be imported again
    assert.ok(await until(() => !btn().disabled, 2000), `still disabled: ${btn().innerHTML}`);
    btn().click();
    assert.ok(await until(() => lore.requests.length === 2));
    lore.stopMs = 0;
});

test('a hidden-definition import can be cancelled too', async () => {
    detail = { ...closedLore(), personality: '', scripts: [] };
    await openCard();
    btn().click();
    assert.ok(await until(() => extract.requests.length === 1));
    assert.ok(dom.el('janitoraiRecoverProgress'), 'no progress banner for the extraction');
    const { signal } = extract.requests[0];
    assert.ok(signal);
    view.closePreview();
    assert.equal(signal.aborted, true);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(saved.length, 0);
});

test('a finished import that the close came too late for still lands in the library', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => lore.requests.length === 1));
    lore.finish(json({ ok: true, card: '', context: {}, books: [], lorebook: { text: 'The harbour is foggy.', passes: 1 } }));
    assert.ok(await until(() => saved.length === 1), 'the import did not finish');
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'success' && /Imported/.test(m))), JSON.stringify(dom.toasts));
});

/** Every markup the element is given, in order. */
function recordMarkup(el) {
    const seen = [];
    const desc = Object.getOwnPropertyDescriptor(el, 'innerHTML');
    Object.defineProperty(el, 'innerHTML', { configurable: true, get: desc.get, set(v) { seen.push(String(v)); desc.set(v); } });
    return seen;
}

test('a locked no-proxy card imports its public parts without a recovery banner', async () => {
    detail = { ...closedLore(), personality: '', allow_proxy: false };
    await openCard();
    const labels = recordMarkup(btn());
    const host = dom.el('janitoraiHiddenNotice');
    const banners = [];
    const insert = host.insertBefore;
    host.insertBefore = (c, ...rest) => { banners.push(c.outerHTML); return insert(c, ...rest); };
    btn().click();
    assert.ok(await until(() => saved.length === 1), 'not imported');
    host.insertBefore = insert;
    assert.ok(!labels.some(l => /Opening a chat|Extracting/.test(l)), labels.join(' | '));
    assert.deepEqual(banners, []);
    assert.equal(sent('/janitorai-recover').filter(c => !/cancel|progress/.test(c.url)).length, 0);
    assert.equal(sent('/janitorai-lore-capture').length, 0);
    assert.equal(sent('/janitorai-extract').length, 0);
    assert.ok(!calls.some(c => /recover-progress/.test(c.url)));
});

test('the lorebook note promises a capture only when the import will run one', async () => {
    const note = () => dom.el('janitoraiCharLorebook').innerHTML;
    // locked and no proxy: the import skips the capture
    detail = { ...closedLore(), personality: '', allow_proxy: false };
    await openCard();
    assert.ok(await until(() => /closed or script lorebook/.test(note())), note());
    assert.ok(!/importing fires/.test(note()), note());
    view.closePreview();
    // a public script book with the rebuild off: nothing converts it
    dom.store.set('janitoraiLoreRebuild', false);
    try {
        detail = { ...closedLore(), scripts: [{ type: 'advanced', is_public: true, id: 's1', title: 'Script' }] };
        await openCard();
        assert.ok(await until(() => /closed or script lorebook/.test(note())), note());
        assert.ok(!/importing fires/.test(note()), note());
        assert.match(note(), /rebuild/i);
    } finally {
        dom.store.delete('janitoraiLoreRebuild');
    }
    view.closePreview();
    // a closed book the import does capture
    detail = closedLore();
    await openCard();
    assert.ok(await until(() => /importing fires/.test(note())), note());
});

test('a failed import says so and arms Import again', async () => {
    env.st.fail = true;
    try {
        await openCard();
        btn().click();
        assert.ok(await until(() => lore.requests.length === 1));
        lore.finish(json({ ok: true, card: '', context: {}, books: [], lorebook: { text: 'The harbour is foggy.', passes: 1 } }));
        assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'error' && /Import failed/.test(m))), JSON.stringify(dom.toasts));
        assert.equal(btn().disabled, false);
        assert.equal(dom.el('janitoraiRecoverProgress'), null, 'the progress banner is gone');
    } finally {
        env.st.fail = false;
    }
});
