// Replace from the Saucepan preview's duplicate warning: the old character is deleted only when the
// new one is ready to be written, and a delete is always followed by the write (or by a plain
// message). Back on the duplicate warning never leaves the card un-importable.
// Drives the real browse view and provider; cl-helper, Saucepan and CL's library calls are faked.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({
    saucepanToken: 'tok',
    saucepanCaptureLink: 'https://capture.example.workers.dev/#capture=c&read=r',
    disabledProviders: [],
});
const { CoreAPI, routes, saved, dom } = env;
const provider = (await import('../modules/providers/saucepan/saucepan-provider.js')).default;
const view = (await import('../modules/providers/saucepan/saucepan-browse.js')).default;
await env.initProvider(provider);
view.provider = { id: 'saucepan', name: 'Saucepan' };
CoreAPI.getProvider = () => provider;

const ID = '2b3c4d5e-0000-4000-8000-00000000beef';
const companion = {
    id: ID, name: 'Mira', display_name: 'Mira', open_definition: true, providers_profile: 'custom_and_vetted',
    author_handle: 'maker', author_id: 'u9', tags: [], starting_scenarios_fragments: [],
    image: { highres_url: 'https://saucepan.ai/cdn/mira.png' },
};
// Saucepan's fragment envelope for one unshuffled piece, with its proof.
const rotl = (w, b) => ((w << b) | (w >>> (32 - b))) >>> 0;
function proof(text) {
    let h = (2166136261 ^ rotl(0, 7) ^ rotl(0, 13)) >>> 0;
    for (const byte of new TextEncoder().encode(text)) h = Math.imul(h ^ byte, 16777619) >>> 0;
    return h;
}
const frag = (text) => ({ fragments: [{ key: 0, text, proof: proof(text) }], mask: 0 });
routes.set(`/api/v2/companions/${ID}`, () => json({ companion }));
routes.set('/api/v1/companion/definition', () => json({ sections: [{ title: 'Companion Core', content: frag('Mira keeps the lighthouse.') }] }));
routes.set('/api/v1/search', () => json({ companions: [], total_count: 0 }));
routes.set('/saucepan-me', () => json({}));
routes.set('/janitorai-recover-progress', () => json({ phase: 'send', chars: 0 }));
const CAPTURED = { ok: true, sections: [{ label: 'Roleplay Card', text: 'Mira keeps the lighthouse.' }], lore: [], sends: 1, requests: 1 };
let capture;
routes.set('/saucepan-capture', (body, opts) => new Promise((resolve, reject) => {
    capture.started = true;
    capture.finish = () => resolve(json(CAPTURED));
    opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
}));

const OLD = { avatar: 'Mira.png', name: 'Mira' };
const log = [];
let choice;
let onDelete = () => {};
window.checkCharacterForDuplicatesAsync = async () => [{ char: OLD, score: 90 }];
window.showPreImportDuplicateWarning = () => { log.push('warned'); return choice(); };
window.deleteCharacter = async (c) => { log.push(`deleted ${c.avatar}`); await onDelete(); return true; };
const realPush = saved.push.bind(saved);
saved.push = (card) => { log.push('written'); return realPush(card); };

const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 15)); } return false; };
const btn = () => dom.el('saucepanImportBtn');
async function openCard() {
    view.openPreview({ id: ID, _companion: companion });
    assert.ok(await until(() => !btn().disabled && /Import/.test(btn().innerHTML)), `not ready: ${btn().innerHTML}`);
}

dom.absent('saucepanSheetTop');
view.activate(dom.el('onlineView'), { domRecreated: true });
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
    view.closePreview();
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(log, ['warned'], 'the old character was deleted for an import that was stopped');
    assert.equal(saved.length, 0);
    assert.ok(!dom.toasts.some(([t]) => t === 'error' || t === 'success'), JSON.stringify(dom.toasts));
});

test('closing the card during the capture says the import stopped (re-review Minor 12)', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started), 'capture never started');
    view.closePreview();
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'info' && /stopped/i.test(m))), JSON.stringify(dom.toasts));
});

test('Replace deletes the old character only once the new one is ready, right before writing it', async () => {
    await openCard();
    btn().click();
    assert.ok(await until(() => capture.started));
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(log, ['warned']);
    capture.finish();
    assert.ok(await until(() => saved.length === 1), 'not imported');
    assert.deepEqual(log, ['warned', `deleted ${OLD.avatar}`, 'written']);
});

test('once the old character is deleted, closing the card no longer stops the write', async () => {
    onDelete = () => view.closePreview();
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
    assert.ok(await until(() => dom.toasts.some(([t, m]) => t === 'error' && /removed/i.test(m) && /Mira/.test(m))), JSON.stringify(dom.toasts));
});

test('Back on the duplicate warning, then closing and reopening the card: Import works again', async () => {
    choice = () => new Promise(() => {});
    await openCard();
    btn().click();
    assert.ok(await until(() => log.length === 1));
    view.closePreview();
    await new Promise(r => setTimeout(r, 60));
    await openCard();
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
    btn().click();
    assert.ok(await until(() => capture.started));
    answerFirst({ choice: 'skip' });
    await new Promise(r => setTimeout(r, 60));
    btn().dispatch('click');
    await new Promise(r => setTimeout(r, 60));
    assert.equal(log.length, 2, 'a third import started beside the second');
});
