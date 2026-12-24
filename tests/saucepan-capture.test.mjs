// Saucepan capture: the link parser, the cl-helper call, how a capture folds into the card, the
// import's message, and update checks on a captured card. Real modules; cl-helper and Saucepan are
// faked at the request boundary.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({});
const { routes, calls, saved, toasts, dom } = env;
const api = await import('../modules/providers/saucepan/saucepan-api.js');
const provider = (await import('../modules/providers/saucepan/saucepan-provider.js')).default;
await env.initProvider(provider);
const { parseCaptureLink, captureSaucepanCompanion, applySaucepanCapture, stripUserDescription } = api;

const LINK_TEXT = 'https://capture.example.workers.dev/#capture=cap-key&read=read-key';
const LINK = parseCaptureLink(LINK_TEXT);
const ID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const PERSONA = 'I am the chatter: tall, freckled, afraid of crabs.';
const SYSTEM = [
    'Provider prompt.',
    '[ Instructions ]', 'Stay in character.',
    '[ Roleplay Card ]', 'Mira is a lighthouse keeper on a storm coast.',
    '[ User Description ]', PERSONA,
    '[ Lore ]', '[The Lamp]:', 'The lamp never goes out.',
].join('\n');

const lockedCapture = (over = {}) => ({
    ok: true,
    sections: [
        { label: 'Instructions', text: 'Stay in character.' },
        { label: 'Roleplay Card', text: 'Mira is a lighthouse keeper on a storm coast.' },
        { label: 'Scenario', text: 'A storm is coming.' },
        { label: 'User Description', text: PERSONA },
    ],
    lore: [{ title: 'The Lamp', content: 'The lamp never goes out.' }, { title: '', content: 'An untitled chunk.' }],
    greeting: 'The door creaks open.',
    exampleDialogue: '',
    raw: { system: SYSTEM, turns: [{ role: 'user', text: 'hello' }] },
    sends: 2, requests: 2,
    ...over,
});
const baseCard = (over = {}) => ({
    spec: 'chara_card_v2', spec_version: '2.0',
    data: { name: 'Mira', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], extensions: { saucepan: { id: ID } }, ...over },
});

// --- parseCaptureLink -------------------------------------------------------------------------

test('parseCaptureLink reads endpoint and both keys from the link in Settings', () => {
    assert.deepEqual(parseCaptureLink(LINK_TEXT), { endpoint: 'https://capture.example.workers.dev', captureKey: 'cap-key', readKey: 'read-key' });
    assert.deepEqual(parseCaptureLink(' https://x.example/cap///#capture=a&read=b '), { endpoint: 'https://x.example/cap', captureKey: 'a', readKey: 'b' });
});

test('parseCaptureLink refuses http, missing keys and junk', () => {
    assert.equal(parseCaptureLink('http://x.example/#capture=a&read=b'), null);
    assert.equal(parseCaptureLink('https://x.example/#capture=a'), null);
    assert.equal(parseCaptureLink('https://x.example/#read=b'), null);
    assert.equal(parseCaptureLink('not a url'), null);
    assert.equal(parseCaptureLink(''), null);
    assert.equal(parseCaptureLink(null), null);
});

// --- captureSaucepanCompanion -------------------------------------------------------------------

test('captureSaucepanCompanion: no link asks for one in Settings', async () => {
    await assert.rejects(captureSaucepanCompanion(ID, null), /capture endpoint link under Settings/);
});

test('captureSaucepanCompanion maps cl-helper failures to readable errors', async () => {
    routes.set('/saucepan-capture', () => ({ ok: false, status: 404, json: async () => { throw new Error('not json'); } }));
    await assert.rejects(captureSaucepanCompanion(ID, LINK), /cl-helper is too old/);
    routes.set('/saucepan-capture', () => json({ ok: false, blocked: true, error: 'This companion only runs on Saucepan\'s own models.' }, 502));
    await assert.rejects(captureSaucepanCompanion(ID, LINK), (e) => e.blocked === true && /own models/.test(e.message));
    routes.set('/saucepan-capture', () => json({ ok: false }, 500));
    await assert.rejects(captureSaucepanCompanion(ID, LINK), (e) => /HTTP 500/.test(e.message) && e.blocked === false);
    routes.set('/saucepan-capture', () => json({ ok: true, sections: [], lore: [], sends: 1 }));
    const data = await captureSaucepanCompanion(ID, LINK, { queries: ['', 'the lamp'] });
    assert.equal(data.sends, 1);
    const body = calls.filter(c => c.url.includes('/saucepan-capture')).at(-1).body;
    assert.deepEqual(body.queries, ['the lamp']);
    assert.equal(body.captureKey, 'cap-key');
    assert.match(body.jobId, /^spcap_/);
});

test('captureSaucepanCompanion: aborting stops the request at once and tells cl-helper to stop', async () => {
    const seen = [];
    routes.set('/saucepan-capture', (body, opts) => new Promise((resolve, reject) => {
        seen.push({ body, signal: opts?.signal });
        opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const ac = new AbortController();
    const run = captureSaucepanCompanion(ID, LINK, { signal: ac.signal });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(seen.length, 1);
    assert.ok(seen[0].signal, 'the capture request carries the signal');
    ac.abort();
    await assert.rejects(run);
    const cancel = calls.filter(c => c.url.includes('/janitorai-recover-cancel')).at(-1);
    assert.equal(cancel?.body?.jobId, seen[0].body.jobId);
});

// --- applySaucepanCapture ---------------------------------------------------------------------

test('applySaucepanCapture, locked: the definition and every section fill the card; lore becomes entries', () => {
    const card = applySaucepanCapture(baseCard(), lockedCapture(), { fillDefinition: true });
    const d = card.data;
    assert.equal(d.description, 'Mira is a lighthouse keeper on a storm coast.');
    assert.equal(d.system_prompt, 'Stay in character.');
    assert.equal(d.scenario, 'A storm is coming.');
    assert.equal(d.first_mes, 'The door creaks open.');
    const entries = d.character_book.entries;
    assert.deepEqual(entries.map(e => [e.content, e.enabled, e.keys]), [
        ['The lamp never goes out.', true, ['The Lamp']],
        ['An untitled chunk.', false, []],
    ]);
    const kept = d.extensions.saucepan.capture;
    assert.ok(!kept.sections.some(s => /user description/i.test(s.label)), 'the persona section is not kept');
    assert.ok(!kept.raw.system.includes(PERSONA), 'the persona is cut from the raw prompt');
    assert.ok(kept.raw.system.includes('[ Lore ]') && kept.raw.system.includes('Mira is a lighthouse keeper'));
    assert.deepEqual(kept.filled.sort(), ['description', 'first_mes', 'scenario', 'system_prompt']);
});

test('applySaucepanCapture, open: what extraction found stays, a fuller copy replaces it, gaps fill', () => {
    const card = baseCard({
        description: 'Mira is a lighthouse keeper',
        system_prompt: 'Native advanced prompt.',
        first_mes: 'Native greeting.',
    });
    applySaucepanCapture(card, lockedCapture({ exampleDialogue: '{{char}}: Native greeting.' }));
    const d = card.data;
    assert.equal(d.description, 'Mira is a lighthouse keeper on a storm coast.', 'the fuller captured copy wins');
    assert.equal(d.system_prompt, 'Native advanced prompt.', 'a different native value is kept');
    assert.equal(d.first_mes, 'Native greeting.');
    assert.equal(d.scenario, 'A storm is coming.');
    assert.equal(d.mes_example, '', 'turn examples that only repeat the greeting are not example dialogue');
    assert.deepEqual(d.extensions.saucepan.capture.filled.sort(), ['description', 'scenario']);
});

test('applySaucepanCapture appends lore after an existing book with unique ids', () => {
    const card = baseCard({ character_book: { name: 'b', entries: [{ id: 0, content: 'a' }, { id: 4, content: 'b' }] } });
    applySaucepanCapture(card, lockedCapture());
    const ids = card.data.character_book.entries.map(e => e.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, [0, 4, 5, 6]);
});

// --- stripUserDescription (the persona never stays in the stored prompt) ----------------------

test('stripUserDescription cuts the persona section whatever its case or spacing, up to the next section', () => {
    for (const heading of ['[ User Description ]', '[ User description ]', '[ USER DESCRIPTION ]', '[ User   Description ]', '[ User\tDescription ]  ']) {
        const sys = `Intro.\n[ Roleplay Card ]\nThe card.\n${heading}\n${PERSONA}\nSecond persona line.\n[ lore ]\n[Lamp]:\nLamp text.`;
        const out = stripUserDescription(sys);
        assert.ok(!out.includes(PERSONA) && !out.includes('Second persona line'), `${JSON.stringify(heading)} kept the persona: ${out}`);
        assert.ok(out.includes('The card.') && out.includes('[ lore ]') && out.includes('Lamp text.'), out);
    }
    // persona last: cut to the end
    assert.equal(stripUserDescription(`[ Roleplay Card ]\nCard.\n[ user description ]\n${PERSONA}`).includes(PERSONA), false);
    // a card's own heading does not end the section early, and nothing else is touched
    assert.equal(stripUserDescription('[ Roleplay Card ]\nCard.'), '[ Roleplay Card ]\nCard.');
});

test('the raw prompt kept with the card has no persona even with a lower-case heading', () => {
    const system = SYSTEM.replace('[ User Description ]', '[ User description ]');
    const card = applySaucepanCapture(baseCard(), lockedCapture({ raw: { system, turns: [] } }), { fillDefinition: true });
    assert.ok(!card.data.extensions.saucepan.capture.raw.system.includes(PERSONA));
});

// --- the import's message ---------------------------------------------------------------------

const companion = (over = {}) => ({
    id: ID, name: 'Mira', display_name: 'Mira', open_definition: false, providers_profile: 'custom_and_vetted',
    author_handle: 'maker', author_id: 'u9', tags: [], starting_scenarios_fragments: [],
    image: { highres_url: 'https://saucepan.ai/cdn/mira.png' }, ...over,
});
function fakeSaucepan({ comp = companion(), sections = [], capture = lockedCapture() } = {}) {
    routes.set(`/api/v2/companions/${ID}`, () => json({ companion: comp }));
    routes.set('/api/v1/companion/definition', () => json({ sections }));
    routes.set('/saucepan-capture', () => json(capture));
}
// Saucepan's fragment envelope for one unshuffled piece (slot 0, mask 0), with its proof.
const rotl = (w, b) => ((w << b) | (w >>> (32 - b))) >>> 0;
function proof(text) {
    let h = (2166136261 ^ rotl(0, 7) ^ rotl(0, 13)) >>> 0;
    for (const byte of new TextEncoder().encode(text)) h = Math.imul(h ^ byte, 16777619) >>> 0;
    return h;
}
const frag = (text) => ({ fragments: [{ key: 0, text, proof: proof(text) }], mask: 0 });

beforeEach(() => {
    saved.length = 0;
    toasts.length = 0;
    dom.store.set('saucepanToken', 'tok');
    dom.store.set('saucepanCaptureLink', LINK_TEXT);
});

test('a locked import whose capture brought the definition says so', async () => {
    fakeSaucepan();
    const result = await provider.importCharacter(ID, null, { capture: true });
    assert.equal(result.success, true, result.error);
    assert.equal(saved[0].data.description, 'Mira is a lighthouse keeper on a storm coast.');
    assert.ok(toasts.some(([t, m]) => t === 'success' && /locked definition/.test(m)), JSON.stringify(toasts));
});

test('a locked import whose capture had no definition does not claim one', async () => {
    const capture = lockedCapture({ sections: [{ label: 'Instructions', text: 'Stay in character.' }] });
    fakeSaucepan({ capture });
    const result = await provider.importCharacter(ID, null, { capture: true });
    assert.equal(result.success, true, result.error);
    assert.equal(saved[0].data.description, '');
    assert.ok(!toasts.some(([, m]) => /Captured the locked definition/.test(m)), JSON.stringify(toasts));
    const warn = toasts.find(([t]) => t === 'warning');
    assert.ok(warn && /no definition|definition did not come/i.test(warn[1]), JSON.stringify(toasts));
    assert.ok(saved[0].data.extensions.saucepan.capture.raw.system.includes('[ Roleplay Card ]'), 'what was captured is kept');
});

// --- update checks on a captured card ----------------------------------------------------------

test('fields the capture filled are unknown to an update check, not remote deletions', async () => {
    // native extraction of the same companion, now open: no scenario, a shorter description
    fakeSaucepan({ comp: companion({ open_definition: true }), sections: [{ title: 'Companion Core', content: frag('Mira is a lighthouse keeper') }] });
    const card = applySaucepanCapture(baseCard({ description: 'Mira is a lighthouse keeper' }), lockedCapture());
    const local = { data: card.data };
    const linkInfo = provider.getLinkInfo(local);
    const remote = await provider.fetchRemoteCard(linkInfo);
    assert.ok(remote, 'remote card');
    assert.equal(remote.data.scenario, '');
    for (const f of ['description', 'scenario']) assert.ok(remote._unavailableFields?.has(f), `${f} would diff as a remote change`);
    assert.ok(!remote._unavailableFields.has('post_history_instructions'), 'fields the capture did not fill still compare');
});

test('a card captured before the fill record existed protects what Saucepan cannot read, and offers real edits to what it can (re-review Minor 11)', async () => {
    // the companion is open now: native extraction reads its description, but never a scenario or examples
    fakeSaucepan({ comp: companion({ open_definition: true }), sections: [{ title: 'Companion Core', content: frag('Mira, now a lighthouse keeper') }] });
    const card = baseCard({ scenario: 'A storm is coming.', extensions: { saucepan: { id: ID, capture: { capturedAt: '2026-12-22T00:00:00Z', sections: [], lore: [] } } } });
    const remote = await provider.fetchRemoteCard(provider.getLinkInfo({ data: card.data }));
    for (const f of ['scenario', 'mes_example', 'system_prompt', 'post_history_instructions']) {
        assert.ok(remote._unavailableFields?.has(f), f);
    }
    assert.ok(!remote._unavailableFields.has('description'), 'a creator edit to a field Saucepan reads is never offered');
    assert.match(remote.data.description, /now a lighthouse keeper/);
});

test('an uncaptured card compares every field as before', async () => {
    fakeSaucepan({ comp: companion({ open_definition: true }), sections: [{ title: 'Companion Core', content: frag('Mira') }] });
    const remote = await provider.fetchRemoteCard(provider.getLinkInfo({ data: baseCard().data }));
    assert.equal(remote._unavailableFields, undefined);
});

test('a capture that could not remove its temporary provider or chat says what to delete by hand', async () => {
    // cl-helper 1.14 answers cleanupFailed[] with a manual step for each leftover on the user's account.
    const seen = [];
    window.showToast = (message, type = 'info') => { seen.push([type, String(message)]); };
    const manual = 'On Saucepan, open Settings → Custom providers and delete "Character Library capture spcap_x".';
    routes.set('/saucepan-capture', () => json({
        ok: true, sections: [], lore: [], sends: 1,
        cleanupFailed: [{ what: 'provider', name: 'Character Library capture spcap_x', error: 'HTTP 500', manual }],
    }));
    await captureSaucepanCompanion(ID, LINK);
    assert.ok(seen.some(([type, msg]) => type === 'warning' && msg.includes(manual)), JSON.stringify(seen));
    seen.length = 0;
    routes.set('/saucepan-capture', () => json({ ok: false, error: 'Nothing reached the capture endpoint.', cleanupFailed: [{ what: 'chat', id: 'c1', error: 'HTTP 500', manual: 'Delete the chat "Character Library capture".' }] }, 502));
    await assert.rejects(captureSaucepanCompanion(ID, LINK), /Nothing reached/);
    assert.ok(seen.some(([, msg]) => msg.includes('Delete the chat')), JSON.stringify(seen));
});
