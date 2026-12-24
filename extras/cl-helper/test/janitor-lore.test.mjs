// Ported from Glaze's test/janitor_separate_test.dart, janitor_field_diff_test.dart and
// janitor_lore_budget_test.dart. Run: node --test extras/cl-helper/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../janitor-lore.js';

const p1 = () => ({ model: 'test', messages: [
    { role: 'system', content: '[Start a new chat][System: roleplay mode]\n' + "<Aria's Persona>\n" +
        'Aria is a knight of the northern keep. She is stoic and loyal.\n' + "</Aria's Persona>\n" +
        '<UserPersona>\nYou are a traveling merchant named Cole.\n</UserPersona>\n' +
        '<Scenario>\nA storm traps both travelers in a mountain inn.\n</Scenario>\n' +
        'The Northern Keep is an ancient fortress carved into the cliffs. It has stood for a thousand winters.\n\n' +
        'The Frostfang Blade is a legendary sword said to never dull. Only the worthy may wield it.' },
    { role: 'assistant', content: 'Aria nods at you from across the fire. "Cold night."' },
] });
const KEEP = 'The Northern Keep is an ancient fortress carved into the cliffs. It has stood for a thousand winters.';

test('separate: card, name, scenario, first message', () => {
    const p = p1();
    assert.match(L.extractCard(p), /knight of the northern keep/);
    assert.doesNotMatch(L.extractCard(p), /traveling merchant/);
    assert.equal(L.extractCharName(p), 'Aria');
    assert.match(L.extractScenario(p), /storm traps/);
    assert.match(L.extractFirstMessage(p), /Cold night/);
});
test('separate isolates lore into two blocks', () => {
    const p = p1(); const s = L.separate(p, L.extractCard(p));
    for (const x of ['Persona', 'Scenario', 'Start a new chat', 'traveling merchant']) assert.ok(!s.lorebookText.includes(x), x);
    assert.equal(s.entries.length, 2);
    assert.match(s.entries[0], /Northern Keep/); assert.match(s.entries[1], /Frostfang/);
    const labels = new Set(s.removed.map(r => r.label));
    for (const l of ['jailbreak', 'card', 'userPersona', 'scenario']) assert.ok(labels.has(l), l);
});
test('getSystemContent empty', () => { assert.equal(L.getSystemContent({ messages: [] }), ''); assert.equal(L.getSystemContent({}), ''); });
test('public entries subtracted, glyph tolerant', () => {
    const p = p1();
    let s = L.separate(p, L.extractCard(p), [KEEP]);
    assert.ok(!s.lorebookText.includes('Northern Keep')); assert.ok(s.lorebookText.includes('Frostfang'));
    assert.ok(s.removed.some(r => r.label === 'publicLorebook'));
    s = L.separate(p, L.extractCard(p), ['The   Northern Keep is an ancient fortress carved into the cliffs.\nIt has stood for a thousand winters.']);
    assert.ok(!s.lorebookText.includes('Northern Keep'));
    const iso = L.separate(p, L.extractCard(p)).lorebookText;
    const scrubbed = L.withoutPublicEntries(iso, [KEEP]);
    assert.ok(!scrubbed.includes('Northern Keep')); assert.ok(scrubbed.includes('Frostfang')); assert.ok(!scrubbed.includes('\n\n\n'));
    assert.equal(L.withoutPublicEntries(iso, []), iso);
});
test('restoreMacros', () => {
    assert.equal(L.restoreMacros('Aria draws her sword. Aria is loyal.', { charNames: ['Aria'] }), '{{char}} draws her sword. {{char}} is loyal.');
    assert.equal(L.restoreMacros('Aria bows to Cole.', { charNames: ['Aria'], userName: 'Cole' }), '{{char}} bows to {{user}}.');
    assert.equal(L.restoreMacros('Aria Blackwood signs the letter.', { charNames: ['Aria', 'Aria Blackwood'] }), '{{char}} signs the letter.');
    assert.equal(L.restoreMacros('Al always arrives early.', { charNames: ['Al'] }), 'Al always arrives early.');
    assert.equal(L.restoreMacros('Nothing to substitute here.', { charNames: ['', '  '] }), 'Nothing to substitute here.');
});
test('stripJanitorCredit', () => {
    assert.equal(L.stripJanitorCredit('Aria is a knight.\n\ncreated by Some Author 2026© on janitorai.com\n\nShe is loyal.'), 'Aria is a knight.\n\nShe is loyal.');
    assert.equal(L.stripJanitorCredit('Aria is a knight.\n*(Created by xX_author_Xx 2026© on janitor.ai.com)*'), 'Aria is a knight.');
    assert.equal(L.stripJanitorCredit('Aria is a knight. created by Bob (c) 2025 on https://janitorai.com/ She is loyal.'), 'Aria is a knight. She is loyal.');
    const t = 'Aria was created by the gods on Mount Olympus.\n\n\nEnd.';
    assert.equal(L.stripJanitorCredit(t), t);
});
const turn = (user, system = '') => ({ messages: [{ role: 'system', content: system || "<Alice's Persona>Plain character</Alice's Persona>" }, { role: 'user', content: user }] });
test('user-turn lore', () => {
    assert.equal(L.getUserContext(turn('<context>\nAlways active entry.\n</context>\nhi')), 'Always active entry.');
    assert.equal(L.getUserContext(turn('typed <context>not injected</context>')), '');
    assert.equal(L.getUserContext({ messages: [{ role: 'user', content: '<context>old</context>' }, { role: 'user', content: 'new message' }] }), '');
    assert.equal(L.getUserAdditions(turn('injected before\n\nkeywords\n\ninjected after'), 'keywords'), 'injected before\n\ninjected after');
    assert.equal(L.getUserAdditions(turn('keywords keywords'), 'keywords'), null);
    assert.equal(L.getUserAdditions(turn('unrelated'), 'keywords'), null);
    assert.equal(L.getUserAdditions(turn('lore\n\n{{user}}: .\n\nkeywords'), 'keywords'), 'lore');
    assert.equal(L.getUserAdditions(turn('lore\n\n.\n\nkeywords'), 'keywords'), 'lore');
    const note = 'SYSTEM NOTE: Do not include the following words/phrases in your output under any circumstances: "foo", "bar"';
    assert.equal(L.getUserAdditions(turn(`lore\n\nkeywords\n${note}`), 'keywords'), 'lore');
    assert.equal(L.getUserAdditions(turn(`lore\n\nkeywords\n${note}\nother`), 'keywords'), `lore\n\n${note}\nother`);
    let r = L.separate(turn('<context>\nAlways active entry.\n\nTriggered entry.\n\nPublic entry content to remove.\n</context>\n{{user}}: .\n\nkeywords'), '', ['Public entry content to remove.'], 'keywords');
    assert.equal(r.lorebookText, 'Always active entry.\n\nTriggered entry.'); assert.equal(r.entries.length, 2);
    assert.equal(L.separate(turn('untagged lore\n\nkeywords'), '', [], 'keywords').lorebookText, 'untagged lore');
    assert.equal(L.separate(turn('<context>\nEntry.\n</context>\nother text'), '', [], 'keywords').lorebookText, 'Entry.');
    assert.equal(L.separate(turn('<context>\nShared entry text here.\n</context>\nkeywords', "<A's Persona>x</A's Persona>\nShared entry text here."), '', [], 'keywords').lorebookText, 'Shared entry text here.');
    assert.equal(L.separate(turn('.'), '', [], '.').lorebookText, '');
});

const fp = ({ persona = 'Anna is a librarian.\nShe is thirty.', scenario = 'You meet Anna at the library.', example = '<START>\nAnna: Hello.', firstMessage = 'Anna looks up from her book.', tail = '' } = {}) => ({ messages: [
    { role: 'system', content: `[System note: stay in character]\n<Anna's Persona>\n${persona}\n</Anna's Persona>\n<UserPersona>\n{{user}} is a visitor.\n</UserPersona>\n<Scenario>\n${scenario}\n</Scenario>\n<Example dialogs>\n${example}\n</Example dialogs>\n${tail ? tail + '\n' : ''}` },
    { role: 'assistant', content: firstMessage }, { role: 'user', content: '.' }] });
const A = 'The Vaults lie beneath the library, sealed since the flood of 1837.';
const B = 'Marcus Vane runs the night watch and answers to no one in the city.';
const F = (o) => L.fieldsFromPayload(fp(o));
const scan = (o) => L.scanInjectedFields(o);
const CLEAN = { personality: 'Anna is a librarian.\nShe is thirty.', scenario: 'You meet Anna at the library.', example_dialogs: '<START>\nAnna: Hello.', first_message: 'Anna looks up from her book.' };
test('field diff', () => {
    let s = scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}` }), probe: F() });
    assert.deepEqual(s, [{ field: 'scenario', text: A }]);
    s = scan({ capture: F({ persona: `Anna is a librarian.\n${A}\nShe is thirty.` }), probe: F() });
    assert.deepEqual(s, [{ field: 'persona', text: A }]);
    s = scan({ capture: F({ firstMessage: `Anna looks up from her book.\n\n${B}` }), probe: F() });
    assert.deepEqual(s, [{ field: 'firstMessage', text: B }]);
    s = scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}`, firstMessage: `${B}\n\nAnna looks up from her book.` }), probe: F() });
    assert.deepEqual(new Set(s.map(b => b.field)), new Set(['scenario', 'firstMessage']));
    assert.deepEqual(scan({ capture: F(), probe: F() }), []);
    assert.deepEqual(scan({ capture: F({ scenario: 'You  meet Anna at the library — it’s quiet.' }), probe: F({ scenario: "You meet Anna at the library - it's quiet." }) }), []);
    // Under the 24-character cut: kept, flagged short (audit M2), never dropped.
    assert.deepEqual(scan({ capture: F({ scenario: 'You meet Anna at the library.\nIt rains.' }), probe: F() }), [{ field: 'scenario', text: 'It rains.', short: true }]);
    assert.deepEqual(scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}` }), probe: F(), existing: `Some other entry.\n\n${A}` }), []);
    s = scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}\n${B}` }), probe: F(), publicContents: [A] });
    assert.deepEqual(s.map(b => b.text), [B]);
});
test('always-on entries and baselines', () => {
    const probe = F({ scenario: `You meet Anna at the library.\n${A}` });
    assert.deepEqual(scan({ capture: probe, probe, clean: L.fieldsFromMeta(CLEAN) }), [{ field: 'scenario', text: A }]);
    const s = scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}\n${B}` }), probe, clean: L.fieldsFromMeta({ personality: CLEAN.personality, scenario: CLEAN.scenario, first_message: CLEAN.first_message }) });
    assert.equal(s.length, 2); assert.equal(s.map(b => b.text).join('\n\n').split(A).length - 1, 1);
    assert.deepEqual(scan({ capture: F(), probe: F(), clean: L.fieldsFromMeta({ personality: '', scenario: '', first_message: '' }) }), []);
    const snap = F({ firstMessage: 'Anna waves from the reading room.' });
    assert.deepEqual(scan({ capture: snap, probe: snap, clean: L.fieldsFromMeta({ ...CLEAN, first_messages: ['Anna waves from the reading room.'] }) }), []);
    assert.deepEqual(scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}` }) }), []);
    assert.deepEqual(scan({ capture: F({ scenario: `You meet Anna at the library.\n${A}` }), clean: L.fieldsFromMeta(CLEAN) }).map(b => b.text), [A]);
});
test('withoutInjected', () => {
    const sc = `You meet Anna at the library.\n${A}`;
    const s = scan({ capture: F({ scenario: sc }), probe: F() });
    assert.equal(L.withoutInjected(sc, 'scenario', s), 'You meet Anna at the library.');
    assert.equal(L.withoutInjected(sc, 'persona', s), sc);
    const persona = `Anna is a librarian.\n${A}\nShe is thirty.`;
    const pr = F({ persona });
    const s2 = scan({ capture: pr, probe: pr, clean: L.fieldsFromMeta({ personality: 'Anna is a librarian.\nShe is thirty.' }) });
    assert.equal(L.withoutInjected(persona, 'persona', s2), 'Anna is a librarian.\nShe is thirty.');
    assert.equal(L.withoutInjected('Anna.\n\n\n\nBob.', 'persona', []), 'Anna.\n\n\n\nBob.');
});
const budget = L.makeLoreBudget((t) => t.replace(/\s/g, '').length);
const bp = ({ persona = 'Anna.', tail = '' } = {}) => ({ messages: [{ role: 'system', content: `[System note]\n<Anna's Persona>\n${persona}\n</Anna's Persona>\n<Scenario>\nThe library.\n</Scenario>\n${tail}` }] });
test('lore budget', () => {
    assert.equal(budget.loreTokens(bp({ tail: 'x'.repeat(500) })), 500);
    assert.equal(budget.loreTokens(bp({ persona: `Anna.\n${'y'.repeat(300)}`, tail: 'z'.repeat(200) }), { probe: bp() }), 500);
    assert.equal(budget.loreTokens(bp({ tail: 'z'.repeat(50) }), { probe: bp({ persona: `Anna. ${'y'.repeat(300)}` }) }), 50);
    const p = bp(); p.messages.push({ role: 'user', content: `<context>\n${'u'.repeat(400)}\n</context>\n{{user}}: .\n\nkeys` });
    assert.equal(budget.loreTokens(p, { submitted: 'keys' }), 400); assert.equal(budget.loreTokens(p), 400);
    const near = L.LORE_TOKEN_CAP - L.LORE_SATURATION_MARGIN;
    assert.equal(budget.isSaturated(bp({ tail: 'z'.repeat(near) })), true);
    assert.equal(budget.isSaturated(bp({ tail: 'z'.repeat(near - 1) })), false);
});
test('splitTrigger and merge', () => {
    assert.deepEqual(L.splitTrigger('aaaa\n\nbbbb\n\ncccc\n\ndddd'), ['aaaa\n\nbbbb', 'cccc\n\ndddd']);
    const long = 'L'.repeat(100);
    assert.deepEqual(L.splitTrigger(`a\n\n${long}\n\nb`), [`a\n\n${long}`, 'b']);
    assert.deepEqual(L.splitTrigger('one\ntwo'), ['one', 'two']);
    assert.deepEqual(L.splitTrigger('First one. Second one.'), ['First one.', 'Second one.']);
    assert.deepEqual(L.splitTrigger('alpha beta'), ['alpha', 'beta']);
    assert.deepEqual(L.splitTrigger('  Anna  '), ['Anna']);
    const t = 'p1 line\np1 more\n\np2\n\np3 has. Two sentences.';
    const parts = L.splitTrigger(t); assert.equal(parts.length, 2); assert.equal(parts.join('\n\n'), t);
    assert.equal(L.mergeLorebookTexts(['Entry A\n\nEntry B', 'entry   b\n\nEntry C', '', 'Entry A']), 'Entry A\n\nEntry B\n\nEntry C');
    const base = 'Anna is a librarian.', la = 'The library hides a sealed basement archive.', lb = 'Anna once served in the royal cartography corps.';
    const s = L.scanInjectedFields({ probe: { persona: base }, capture: { persona: `${base}\n${la}` }, extraCaptures: [{ persona: `${base}\n${la}` }, { persona: `${base}\n${lb}` }] });
    assert.deepEqual(s.map(b => b.text), [la, lb]);
});
test('real tokenizer loads from SillyTavern', async () => {
    const b = await L.loadLoreBudget();
    assert.ok(b.count('hello world') > 0);
    console.log('tiktoken exact:', b.exact, 'hello world =', b.count('hello world'));
});
test('greetings', () => {
    assert.deepEqual(L.normalizeExtractedGreetings({ chat: ['Hi', 'Yo'], catalog: ['Hi', ''], captured: 'Hi there' }), { firstMes: 'Hi', alternates: ['Yo'] });
    assert.deepEqual(L.normalizeExtractedGreetings({ chat: [], catalog: [''], captured: 'Captured' }), { firstMes: 'Captured', alternates: [] });
});
test('script records', () => {
    assert.equal(L.parseScriptRecord({ script: JSON.stringify([{ content: 'x', key: ['a'] }]) }).entries.length, 1);
    assert.match(L.parseScriptRecord({ script: 'const loreEntries = [{ keywords: ["a"] }];' }).jsSource, /loreEntries/);
    const html = `<script>window.mbxM.push(JSON.parse(${JSON.stringify(JSON.stringify({ a: { scriptPublishedContent: { content: 'A dark world.' } } }))}))</script>`;
    assert.equal(L.parsePublishedContent(html), 'A dark world.');
});

test('restoreMacros replaces whole names only (audit M1)', () => {
    assert.equal(L.restoreMacros('The Annual Harvest. Ann waits.', { charNames: ['Ann'] }), 'The Annual Harvest. {{char}} waits.');
    assert.equal(L.restoreMacros("Ann's sword, Joanna's shield, (Ann).", { charNames: ['Ann'] }), "{{char}}'s sword, Joanna's shield, ({{char}}).");
    // Letters beyond ASCII count as word characters too.
    assert.equal(L.restoreMacros('Zoë and Zoëlle; Ännchen met Änn.', { charNames: ['Zoë', 'Änn'] }), '{{char}} and Zoëlle; Ännchen met {{char}}.');
    assert.equal(L.restoreMacros('Mira-chan and Mira_2 and Mira2 and Mira.', { charNames: ['Mira'] }), '{{char}}-chan and Mira_2 and Mira2 and {{char}}.');
    // The user sentinel is a random token, so it is replaced wherever it occurs.
    assert.equal(L.restoreMacros('Hi A1B2C3D4E5s.', { userName: 'A1B2C3D4E5' }), 'Hi {{user}}s.');
});

test('short injected lore is kept and flagged, and never taken out of the card (audit M2)', () => {
    const s = scan({ capture: F({ persona: 'Anna is a librarian.\nShe is thirty.\nMira is a vampire.' }), probe: F() });
    assert.deepEqual(s, [{ field: 'persona', text: 'Mira is a vampire.', short: true }]);
    // Punctuation-only differences are not lore.
    assert.deepEqual(scan({ capture: F({ scenario: 'You meet Anna at the library.\n***' }), probe: F() }), []);
    // A short line the probe has and the catalog lacks may be formatting, so the card keeps it.
    const persona = 'Anna is a librarian.\nShe is thirty.\nShe hums.';
    const pr = F({ persona });
    const s2 = scan({ capture: pr, probe: pr, clean: L.fieldsFromMeta({ personality: 'Anna is a librarian.\nShe is thirty.' }) });
    assert.deepEqual(s2, [{ field: 'persona', text: 'She hums.', short: true }]);
    assert.equal(L.withoutInjected(persona, 'persona', s2), persona);
});

test('restoreMacros finds names in scripts without word breaks (re-review Minor 8)', () => {
    assert.equal(L.restoreMacros('佐藤美咲は図書館で働いている。美咲の友達。', { charNames: ['佐藤美咲'] }), '{{char}}は図書館で働いている。美咲の友達。');
    assert.equal(L.restoreMacros('김민수는 웃었다. 김민수의 집.', { charNames: ['김민수'] }), '{{char}}는 웃었다. {{char}}의 집.');
    // Names that carry regex and set syntax are matched literally.
    assert.equal(L.restoreMacros('Jean-Luc nods. Dr. [Who] (x) waves.', { charNames: ['Jean-Luc', 'Dr. [Who] (x)'] }), '{{char}} nods. {{char}} waves.');
    assert.equal(L.restoreMacros('สมชายยิ้ม', { charNames: ['สมชาย'] }), '{{char}}ยิ้ม');
    // A Latin name inside Japanese text, and Latin words around it, still go by word.
    assert.equal(L.restoreMacros('これはAnnです。The Annual Harvest.', { charNames: ['Ann'] }), 'これは{{char}}です。The Annual Harvest.');
    assert.equal(L.restoreMacros('Mira smiles. Annual.', { charNames: ['Mira'] }), '{{char}} smiles. Annual.');
});

test('two-character names in scripts without spaces become {{char}}; two-letter Latin names stay', () => {
    assert.equal(L.restoreMacros('美咲は笑った。美咲の家。', { charNames: ['美咲'] }), '{{char}}は笑った。{{char}}の家。');
    assert.equal(L.restoreMacros('민수는 웃었다.', { charNames: ['민수'] }), '{{char}}는 웃었다.');
    assert.equal(L.restoreMacros('小雪が来た。', { charNames: ['小雪'] }), '{{char}}が来た。');
    // A two-letter Latin name could be a common word ("An", "Al"), so it is still left alone.
    assert.equal(L.restoreMacros('An apple. An is here.', { charNames: ['An'] }), 'An apple. An is here.');
    // A mixed name (one Latin letter, one Han) is not an unspaced name.
    assert.equal(L.restoreMacros('A美 smiles.', { charNames: ['A美'] }), 'A美 smiles.');
    // A single character is never replaced.
    assert.equal(L.restoreMacros('雪が降る。', { charNames: ['雪'] }), '雪が降る。');
});

test('catalog fields can be macro-restored like the captured ones, so card lines are never lore (re-review Minor 7)', () => {
    const meta = { name: 'Mira', personality: 'Name: Mira\nAge: 25\nMira is a tall woman who loves the sea and old songs.\nLikes: cats', scenario: '', first_message: 'Hi.' };
    const macro = (t) => L.restoreMacros(t, { charNames: ['Mira'], userName: 'ZZZZZZ' });
    const probe = { persona: macro(meta.personality), scenario: '', example: '', firstMessage: 'Hi.' };
    assert.equal(L.fieldsFromMeta(meta, macro).persona, probe.persona);
    assert.deepEqual(L.scanInjectedFields({ capture: probe, probe: null, clean: L.fieldsFromMeta(meta, macro) }), []);
});
