// Replace from the JanitorAI preview's duplicate warning: the old character is deleted only when
// the new one is ready to be written, and a delete is always followed by the write (or by a plain
// message). Back on the duplicate warning never leaves the card un-importable.
// Drives the real browse view and provider; cl-helper and CL's library calls are faked.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({});
const { CoreAPI, routes, saved, dom } = env;
const provider = (await import('../modules/providers/janitorai/janitorai-provider.js')).default;
const view = (await import('../modules/providers/janitorai/janitorai-browse.js')).default;
await env.initProvider(provider);
view.provider = provider;
CoreAPI.getProvider = () => provider;
CoreAPI.getLlmSettings = async () => ({ profiles: [], activeSource: 'openai', activeModel: 'm' });
CoreAPI.callLLM = async () => JSON.stringify({ entries: [{ comment: 'Harbour', key: ['harbour'], content: 'The harbour is foggy and full of smugglers at night.' }] });
dom.absent('janitoraiRecoverProgress');

const ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OLD = { avatar: 'Ysolde.png', name: 'Ysolde' };
const detail = {
    id: ID, name: 'Ysolde', personality: 'A smuggler.', first_message: 'Ahoy.', avatar: 'y.png',
    scripts: [{ type: 'lorebook', is_public: false, id: 'p1', title: 'Harbour' }],
};
routes.set('/janitorai-browser-fetch', (body) => json(String(body?.path).includes(`/characters/${ID}`)
    ? { status: 200, body: JSON.stringify(detail) }
    : { status: 200, body: JSON.stringify({ data: [], total: 0 }) }));
routes.set('/janitorai-recover-progress', () => json({ phase: 'trigger' }));
const LORE = { ok: true, card: '', context: {}, books: [], lorebook: { text: 'The harbour is foggy and full of smugglers at night.', passes: 1 } };

/** The lore capture: answers when the test says, rejects when its request is aborted. */
let capture;
routes.set('/janitorai-lore-capture', (body, opts) => new Promise((resolve, reject) => {
    capture.started = true;
    capture.finish = () => resolve(json(LORE));
    opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
}));

// CL's library: one existing copy of this character, and the user's choice on the warning.
const log = [];
let choice;
let onDelete = () => {};
window.checkCharacterForDuplicatesAsync = async () => [{ char: OLD, score: 90 }];
window.showPreImportDuplicateWarning = () => { log.push('warned'); return choice(); };
window.deleteCharacter = async (c) => { log.push(`deleted ${c.avatar}`); await onDelete(); return true; };
const realEmbed = env.saved.push.bind(env.saved);
env.saved.push = (card) => { log.push('written'); return realEmbed(card); };

const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 15)); } return false; };
const btn = () => dom.el('janitoraiImportBtn');
const WAITING = 'The last import of this character is still running or stopping';
async function openCard() {
    window.openJanitoraiCharPreview({ character_id: ID, name: detail.name });
    assert.ok(await until(() => btn().title !== 'Waiting for character details' && btn().title !== WAITING), `not ready: ${btn().innerHTML}`);
}

view.activate(dom.el('onlineView'), { domRecreated: true });
// A capture left running keeps polling cl-helper, and the file would never finish.
after(() => view.closePreview());

beforeEach(async () => {
    view.closePreview();
    await new Promise(r => setTimeout(r, 60));
    log.length = 0;
    saved.length = 0;
    dom.toasts.length = 0;
    capture = { started: false, finish: null };
    choice = async () => ({ choice: 'replace' });
    onDelete = () => {};
    env.st.fail = false;
});

test('Replace, then Back while the capture runs: the old character stays, nothing is said', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started), 'capture never started');
    view.closePreview(); // the phone's Back closes the card
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(log, ['warned'], 'the old character was deleted for an import that was stopped');
    assert.equal(saved.length, 0);
    assert.ok(!dom.toasts.some(([t]) => t === 'error' || t === 'success'), JSON.stringify(dom.toasts));
});

test('Replace deletes the old character only once the new one is ready, right before writing it', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started));
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(log, ['warned'], 'deleted before the new card was ready');
    capture.finish();
    assert.ok(await until(() => saved.length === 1), 'not imported');
    assert.deepEqual(log, ['warned', `deleted ${OLD.avatar}`, 'written']);
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'success' && /Imported/.test(m))), JSON.stringify(dom.toasts));
});

test('once the old character is deleted, closing the card no longer stops the write', async () => {
    onDelete = () => view.closePreview(); // Back pressed while the old card is being deleted
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started));
    capture.finish();
    assert.ok(await until(() => saved.length === 1), `the old card was deleted and nothing replaced it: ${JSON.stringify(log)}`);
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'success' && /Imported/.test(m))), JSON.stringify(dom.toasts));
});

test('if the write fails after the old character was deleted, the user is told plainly, card open or not', async () => {
    env.st.fail = true;
    onDelete = () => view.closePreview();
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started));
    capture.finish();
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'error' && /removed/i.test(m) && /Ysolde/.test(m))), JSON.stringify(dom.toasts));
    assert.equal(saved.length, 1, 'the write was attempted'); // the PNG step ran; SillyTavern refused it
});

test('if the write fails after the old character was deleted, the old card is put back as it was', async () => {
    env.st.fail = false;
    env.st.failTimes = 1;
    env.st.imports.length = 0;
    onDelete = () => {};
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started));
    capture.finish();
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'error' && /put back/i.test(m) && /Ysolde/.test(m))), JSON.stringify(dom.toasts));
    assert.deepEqual(env.st.imports.slice(-1), ['Ysolde.png'], 'the copy went back under its own file name');
    env.st.failTimes = 0;
});

test('Back on the duplicate warning, then closing and reopening the card: Import works again', async () => {
    // the warning hidden without an answer (what CL's overlay close used to do)
    choice = () => new Promise(() => {});
    await openCard();
    btn().click();
    assert.ok(await until(() => log.length === 1));
    view.closePreview();
    await new Promise(r => setTimeout(r, 60));
    await openCard();
    assert.equal(btn().disabled, false, btn().innerHTML);
    btn().click();
    assert.ok(await until(() => log.length === 2), 'the second Import did nothing');
});

test('a hidden warning answered late does not free the newer import of the same card', async () => {
    let answerFirst;
    const answers = [() => new Promise(r => { answerFirst = r; }), async () => ({ choice: 'import' })];
    choice = () => answers.shift()();
    await openCard();
    btn().click();
    assert.ok(await until(() => log.length === 1));
    view.closePreview();
    await new Promise(r => setTimeout(r, 60));
    await openCard();
    btn().click(); // the second import: past the warning, into the capture
    assert.ok(await until(() => capture.started));
    answerFirst({ choice: 'skip' }); // the first, abandoned warning finally answers
    await new Promise(r => setTimeout(r, 60));
    btn().dispatch('click'); // a tap that gets past the disabled button
    await new Promise(r => setTimeout(r, 60));
    assert.equal(log.length, 2, 'a third import started beside the second');
});
