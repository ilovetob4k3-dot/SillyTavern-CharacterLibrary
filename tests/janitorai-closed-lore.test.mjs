// Closed-lorebook imports from JanitorAI: what the card keeps of what the capture brought back.
// Drives the real provider import; cl-helper's answer and the user's LLM are faked.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv, json } from './helpers/import-env.mjs';

const env = await installImportEnv({});
const { CoreAPI, routes, saved, toasts, dom } = env;
const provider = (await import('../modules/providers/janitorai/janitorai-provider.js')).default;
const { buildClosedLoreEntries } = await import('../modules/providers/janitorai/janitorai-lore-build.js');
await env.initProvider(provider);

const ID = '11111111-2222-3333-4444-555555555555';
const BLOCKS = [
    'Aldermoor is a fog-bound harbour city ruled by the Lantern Council.',
    'Captain Ysolde Varn commands the Gullwing and smuggles glass for the Council.',
    'The Drowned Abbey sits under the tidal flats; its bells ring at low water.',
    'Brother Hesk keeps the abbey ledgers and owes Ysolde a debt of salt.',
    'The Lantern Council meets at dusk in the Copper Hall above the docks.',
    'Glass from Merrow Isle burns blue when it touches seawater.',
];
const TEXT = BLOCKS.join('\n\n');
const SCRIPT_SRC = 'const loreEntries = [{ keywords: ["Merrow"], content: "Merrow Isle is ruled by tide witches." }];';

const closedDetail = (extraScripts = []) => ({
    id: ID, name: 'Ysolde', chat_name: 'Ysolde', personality: 'A smuggler captain.', first_message: 'Ahoy.',
    avatar: 'ysolde.png', scripts: [{ type: 'lorebook', is_public: false, id: 'priv-1', title: 'Harbour secrets' }, ...extraScripts],
});

/** What cl-helper's /janitorai-lore-capture answers. */
let capture;
routes.set('/janitorai-lore-capture', () => json({ ok: true, card: '', context: {}, books: [], ...capture }));
/** The user's model: gets the raw text of one request, answers JSON. */
let model;
CoreAPI.getLlmSettings = async () => ({ profiles: [], activeSource: 'openai', activeModel: 'test-model' });
CoreAPI.callLLM = async (messages, opts) => model(messages[1].content, opts, messages);
const rawOf = (userMessage) => userMessage.split(/(?:Raw lorebook text|JavaScript lorebook source) to convert into entries:\n\n/)[1] || '';
const blocksOf = (userMessage) => rawOf(userMessage).split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
const faithful = (msg) => JSON.stringify({ entries: blocksOf(msg).map((content, i) => ({ comment: `E${i}`, key: [`k${i}`], content })) });

beforeEach(() => {
    saved.length = 0;
    toasts.length = 0;
    dom.store.clear();
    capture = { lorebook: { text: TEXT, passes: 1 } };
    model = faithful;
});

async function importCard(detail = closedDetail()) {
    const result = await provider.importCharacter(ID, { _detail: structuredClone(detail) }, {});
    assert.equal(result.success, true, result.error);
    assert.equal(saved.length, 1);
    return saved[0];
}
const closedLoreOf = (card) => card.data.extensions.janitorai.closedLore;
const bookText = (card) => (card.data.character_book?.entries || []).map(e => e.content).join('\n');
const loreToasts = () => toasts.filter(([, m]) => /lorebook|lore\b/i.test(m));

test('a rebuild that drops entries keeps the captured text, says how much is missing, and adds what it left out switched off', async () => {
    // a model that answers for the first two blocks only
    model = (msg) => JSON.stringify({ entries: blocksOf(msg).slice(0, 2).map((content, i) => ({ comment: `E${i}`, key: ['k'], content })) });
    const card = await importCard();
    const lore = closedLoreOf(card);
    assert.equal(lore.raw, TEXT, 'the captured text is stored verbatim');
    for (const b of BLOCKS) assert.ok(bookText(card).includes(b), `missing from the lorebook: ${b}`);
    const entries = card.data.character_book.entries;
    const missed = entries.filter(e => BLOCKS.slice(2).includes(e.content));
    assert.equal(missed.length, 4);
    assert.ok(missed.every(e => e.enabled === false), 'the blocks the model left out are switched off');
    const warn = toasts.find(([type, m]) => type === 'warning' && /cover/i.test(m));
    assert.ok(warn, `no coverage warning in ${JSON.stringify(toasts)}`);
    assert.match(warn[1], /\d+%/);
    assert.match(warn[1], /4 /);
});

test('a faithful rebuild keeps the text too, and does not warn', async () => {
    const card = await importCard();
    assert.equal(closedLoreOf(card).raw, TEXT);
    assert.equal(card.data.character_book.entries.length, BLOCKS.length);
    assert.ok(card.data.character_book.entries.every(e => e.enabled));
    assert.deepEqual(toasts.filter(([t]) => t === 'warning'), []);
    assert.ok(toasts.some(([t, m]) => t === 'success' && /Recovered 6 lorebook entries/.test(m)), JSON.stringify(toasts));
});

test('a hard failure keeps every captured block as a switched-off entry', async () => {
    let calls = 0;
    model = () => { if (++calls >= 1) throw new Error('HTTP 500 from the model'); };
    const card = await importCard();
    const entries = card.data.character_book.entries;
    assert.deepEqual(entries.map(e => e.content), BLOCKS);
    assert.ok(entries.every(e => e.enabled === false));
    assert.equal(closedLoreOf(card).raw, TEXT);
    assert.equal(closedLoreOf(card).rebuilt, 'raw');
    assert.ok(loreToasts().some(([t, m]) => t === 'warning' && /HTTP 500/.test(m)), JSON.stringify(toasts));
});

test('a later chunk failing hard still keeps every block (the earlier rebuilt chunks are not half-kept)', async () => {
    dom.store.set('janitoraiLoreMaxTokens', 1); // one block per request
    let calls = 0;
    model = (msg) => { if (++calls === 3) throw new Error('HTTP 500'); return faithful(msg); };
    const card = await importCard();
    for (const b of BLOCKS) assert.ok(bookText(card).includes(b), b);
    assert.equal(closedLoreOf(card).raw, TEXT);
});

test('a script lorebook that fails to convert keeps its source with the card', async () => {
    capture = { lorebook: { text: '', passes: 1 }, books: [{ id: 's1', title: 'Merrow', isPublic: true, jsSource: SCRIPT_SRC, description: 'Tide witches' }] };
    model = () => { throw new Error('HTTP 500'); };
    const card = await importCard({ ...closedDetail(), scripts: [{ type: 'advanced', is_public: true, id: 's1', title: 'Merrow' }] });
    const scripts = closedLoreOf(card).scripts;
    assert.equal(scripts?.length, 1);
    assert.equal(scripts[0].source, SCRIPT_SRC);
    assert.equal(scripts[0].title, 'Merrow');
    const kept = card.data.character_book?.entries?.find(e => e.content.includes(SCRIPT_SRC));
    assert.ok(kept, 'the source is also in the lorebook, as an entry');
    assert.equal(kept.enabled, false);
    assert.ok(loreToasts().some(([t, m]) => t === 'warning' && /Merrow/.test(m)), JSON.stringify(toasts));
});

test('with the rebuild off a script lorebook is kept as source, next to the raw closed lore', async () => {
    dom.store.set('janitoraiLoreRebuild', false);
    capture = { lorebook: { text: TEXT, passes: 1 }, books: [{ id: 's1', title: 'Merrow', isPublic: true, jsSource: SCRIPT_SRC }] };
    model = () => { throw new Error('the model must not be called with the rebuild off'); };
    const card = await importCard(closedDetail([{ type: 'advanced', is_public: true, id: 's1', title: 'Merrow' }]));
    assert.equal(closedLoreOf(card).scripts?.[0]?.source, SCRIPT_SRC);
    assert.ok(bookText(card).includes(SCRIPT_SRC));
    for (const b of BLOCKS) assert.ok(bookText(card).includes(b));
    assert.ok(card.data.character_book.entries.every(e => e.enabled === false));
});

test('a converted script lorebook still keeps its source', async () => {
    capture = { lorebook: { text: '', passes: 1 }, books: [{ id: 's1', title: 'Merrow', isPublic: true, jsSource: SCRIPT_SRC }] };
    model = () => JSON.stringify({ entries: [{ comment: 'Merrow', key: ['Merrow'], content: 'Merrow Isle is ruled by tide witches.' }] });
    const card = await importCard({ ...closedDetail(), scripts: [{ type: 'advanced', is_public: true, id: 's1', title: 'Merrow' }] });
    assert.equal(closedLoreOf(card).scripts?.[0]?.source, SCRIPT_SRC);
    assert.equal(closedLoreOf(card).scripts[0].converted, true);
    assert.ok(card.data.character_book.entries.some(e => e.enabled && /tide witches/.test(e.content)));
});

test('a capture that fired no closed lore says so, with what to try', async () => {
    capture = { lorebook: { text: '', passes: 1 } };
    await importCard();
    const info = toasts.find(([t, m]) => t === 'info' && /trigger/i.test(m));
    assert.ok(info, `no info toast in ${JSON.stringify(toasts)}`);
    assert.match(info[1], /Extra trigger words/);
});

test('an incomplete capture is reported, with the reason, and stored with the card', async () => {
    const incomplete = [
        { reason: 'split-limit', detail: 'JanitorAI capped the lore on every pass; 2 trigger pieces were not sent' },
        { reason: 'probe-saturated', detail: 'the "." probe already hit the lore cap' },
    ];
    capture = { lorebook: { text: TEXT, passes: 4, incomplete } };
    const card = await importCard();
    assert.deepEqual(closedLoreOf(card).incomplete, incomplete);
    const warn = toasts.find(([t, m]) => t === 'warning' && /incomplete/i.test(m));
    assert.ok(warn, JSON.stringify(toasts));
    assert.match(warn[1], /2 trigger pieces were not sent/);
    assert.match(warn[1], /probe already hit the lore cap/);
});

test('an older cl-helper (no incomplete field) reports no incompleteness', async () => {
    const card = await importCard();
    assert.equal(closedLoreOf(card).incomplete, undefined);
    assert.ok(!toasts.some(([, m]) => /incomplete/i.test(m)));
});

test('an incomplete capture that fired nothing says why in the no-lore message', async () => {
    capture = { lorebook: { text: '', passes: 1, incomplete: [{ reason: 'trigger-failed', detail: 'JanitorAI did not answer the trigger message' }] } };
    const card = await importCard();
    assert.deepEqual(closedLoreOf(card).incomplete, capture.lorebook.incomplete);
    assert.ok(toasts.some(([, m]) => /did not answer the trigger message/.test(m)), JSON.stringify(toasts));
});

test('closed lore appended to a public lorebook keeps every entry id unique', async () => {
    // two public books that each number their entries from 0, plus the closed one
    const pub = (title, entries) => ({ type: 'lorebook', is_public: true, id: `pub-${title}`, title, script: JSON.stringify(entries) });
    const detail = closedDetail([
        pub('Streets', [{ id: 0, key: ['Dock'], content: 'The docks.' }, { id: 1, key: ['Hall'], content: 'The hall.' }]),
        pub('People', [{ id: 0, key: ['Mara'], content: 'Mara sells eels.' }, { id: 1, key: ['Tobin'], content: 'Tobin rows.' }]),
    ]);
    const card = await importCard(detail);
    const ids = card.data.character_book.entries.map(e => e.id);
    assert.equal(ids.length, 4 + BLOCKS.length);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`);
    assert.ok(ids.every(id => Number.isInteger(id) && id >= 0));
    assert.ok(bookText(card).includes('Mara sells eels.') && bookText(card).includes('The docks.'));
});

test('buildClosedLoreEntries reports the share of captured text its entries cover', async () => {
    model = (msg) => JSON.stringify({ entries: blocksOf(msg).slice(0, 3).map((content) => ({ comment: 'x', key: ['x'], content })) });
    const built = await buildClosedLoreEntries({ lorebook: { text: TEXT } });
    assert.equal(built.raw, TEXT);
    assert.ok(built.coverage > 0.3 && built.coverage < 0.7, String(built.coverage));
});

test('a capture refused because another one still holds the browser fails the import instead of leaving the lore out', async () => {
    routes.set('/janitorai-lore-capture', () => json({ ok: false, error: 'An extraction is already running; wait for it or close its card to stop it.' }, 409));
    try {
        const result = await provider.importCharacter(ID, { _detail: closedDetail() }, {});
        assert.equal(result.success, false);
        assert.match(result.error, /still running/);
        assert.equal(saved.length, 0, 'no card without its lorebook');
    } finally {
        routes.set('/janitorai-lore-capture', () => json({ ok: true, card: '', context: {}, books: [], ...capture }));
    }
});

test('a public script lorebook is kept as source even when no capture runs (the rebuild off)', async (t) => {
    dom.store.set('janitoraiLoreRebuild', false);
    const SID = '22222222-3333-4444-5555-666666666666';
    let captures = 0;
    const was = routes.get('/janitorai-lore-capture');
    routes.set('/janitorai-lore-capture', (...a) => { captures++; return was(...a); });
    routes.set('/janitorai-browser-fetch', (body) => json(body.path === `/hampter/script/${SID}`
        ? { ok: true, status: 200, body: JSON.stringify({ id: SID, title: 'Merrow', script: SCRIPT_SRC }) }
        : { ok: true, status: 404, body: '{}' }));
    t.after(() => { routes.set('/janitorai-lore-capture', was); routes.delete('/janitorai-browser-fetch'); });
    model = () => { throw new Error('the model must not be called with the rebuild off'); };
    const card = await importCard({ ...closedDetail(), scripts: [{ type: 'advanced', is_public: true, id: SID, title: 'Merrow' }] });
    assert.equal(captures, 0, 'a public script book alone needs no capture');
    assert.equal(closedLoreOf(card)?.scripts?.[0]?.source, SCRIPT_SRC);
    const kept = card.data.character_book?.entries?.find(e => e.content.includes(SCRIPT_SRC));
    assert.ok(kept, 'the source is in the lorebook, as an entry');
    assert.equal(kept.enabled, false);
});

test('two public lorebooks that both number their entries from 0 keep every entry, each with its own id', async () => {
    const { extractCharacterBookFromScripts } = await import('../modules/providers/janitorai/janitorai-api.js');
    const book = (title, names) => ({ type: 'lorebook', is_public: true, title, script: JSON.stringify(names.map((n, i) => ({ id: i, key: [n], content: `${n} lore` }))) });
    const out = extractCharacterBookFromScripts({ scripts: [book('A', ['elf', 'orc']), book('B', ['ship', 'sea'])] });
    assert.equal(out.entries.length, 4);
    assert.equal(new Set(out.entries.map(e => e.id)).size, 4, JSON.stringify(out.entries.map(e => e.id)));
    assert.deepEqual(out.entries.map(e => e.content), ['elf lore', 'orc lore', 'ship lore', 'sea lore']);
});

test('coverage in a script without spaces: a faithful rebuild that adds punctuation still covers the text', async () => {
    const { textCoverage } = await import('../modules/providers/janitorai/janitorai-lore-build.js');
    const text = '佐藤美咲は図書館で働いている。彼女は古い地図を集めるのが好きだ。';
    const faithfulCjk = [{ comment: '美咲', content: '佐藤美咲は、図書館で働いている。彼女は、古い地図を集めるのが好きだ。' }];
    assert.ok(textCoverage(text, faithfulCjk) >= 0.85, String(textCoverage(text, faithfulCjk)));
    const unrelated = [{ comment: 'x', content: '海辺の町には灯台がひとつある。' }];
    assert.ok(textCoverage(text, unrelated) < 0.5, String(textCoverage(text, unrelated)));
    // spaced scripts still go by word
    assert.ok(textCoverage('The keep never sleeps.', [{ content: 'The keep, never sleeps!' }]) === 1);
});
