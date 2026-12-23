// Run: node --test extras/cl-helper/test/saucepan-lore.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../saucepan-lore.js';

const payload = (lore, user = '.') => ({ model: 'm', messages: [
    { role: 'system', content: '.\n\n[ Instructions ]\nStay in character.\n\n[ Writing Style ]\nThird person.\n\n[ Roleplay Card ]\n[RULES]\nNarrate the north.\n\nAria guards the Northern Keep.\n\n[ User Description ]\nName: {{user}}\n \n\nThe Lore section contains retrieved reference entries about the characters, setting, and world, including any supplied rules, examples, or writing guidance.\n\n[ Lore ]\n' + lore.map(([t, c]) => `[${t}]:\n${c}\n`).join('') },
    { role: 'assistant', content: 'Aria looks up.' },
    { role: 'user', content: user },
    { role: 'system', content: '.' },
] });

test('sections, preamble and turns', () => {
    const p = P.parseSaucepanPayload(payload([['Aria', 'A knight.'], ['Northern Keep', 'A fortress.\nOld.']]));
    assert.equal(p.preamble, '.');
    assert.deepEqual(p.sections.map(s => s.label), ['Instructions', 'Writing Style', 'Roleplay Card', 'User Description']);
    assert.equal(p.sections[2].text, '[RULES]\nNarrate the north.\n\nAria guards the Northern Keep.');
    assert.equal(p.sections[3].text, 'Name: {{user}}');
    assert.deepEqual(p.lore, [{ title: 'Aria', content: 'A knight.' }, { title: 'Northern Keep', content: 'A fortress.\nOld.' }]);
    assert.deepEqual(p.assistantTurns, ['Aria looks up.']);
    assert.deepEqual(p.userTurns, ['.']);
    assert.deepEqual(p.trailingSystem, ['.']);
});
test('card subsection headers are not sections', () => {
    const p = P.parseSaucepanPayload(payload([]));
    assert.ok(!p.sections.some(s => s.label === 'RULES'));
});
test('merge dedupes lore and keeps differing section copies as variants', () => {
    const a = P.parseSaucepanPayload(payload([['Aria', 'A knight.']]));
    const b = P.parseSaucepanPayload(payload([['Aria', 'a   knight.'], ['Frostfang', 'A sword.']]));
    b.sections[2].text += '\nExtra.';
    const m = P.mergeSaucepanCaptures([a, b]);
    assert.deepEqual(m.lore.map(l => l.title), ['Aria', 'Frostfang']);
    assert.equal(m.sections.find(s => s.label === 'Roleplay Card').variants.length, 1);
    assert.equal(m.greeting, 'Aria looks up.');
    assert.equal(P.sectionText(m, 'roleplay card').startsWith('[RULES]'), true);
});
test('untitled lore body survives', () => {
    assert.deepEqual(P.parseLoreSection('Just text.'), [{ title: '', content: 'Just text.' }]);
});
test('retrieval queries', () => {
    const card = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ` + 'x'.repeat(600)).join('\n\n');
    const q = P.buildRetrievalQueries(card, ['extra one'], 3);
    assert.equal(q.length, 3);
    assert.equal(q.at(-1), 'extra one');
    assert.ok(q.slice(0, 2).every(x => x.length <= 1500));
    assert.deepEqual(P.buildRetrievalQueries('', [], 3), []);
});

test('a card\'s own spaced headings stay inside the Roleplay Card', () => {
    const r = P.parseSaucepanPayload({ messages: [{ role: 'system', content: '.\n\n[ Roleplay Card ]\nIntro\n\n[ Personality ]\nKind\n\n[ Example Messages ]\n{{char}}: hi\n\n[ User Description ]\nName: x' }] });
    assert.deepEqual(r.sections.map(s => s.label), ['Roleplay Card', 'Example Messages', 'User Description']);
    assert.equal(r.sections[0].text, 'Intro\n\n[ Personality ]\nKind');
    assert.equal(P.exampleSectionText(P.mergeSaucepanCaptures([r])), '{{char}}: hi');
});

test('turns ahead of the first send split into examples and the greeting', () => {
    const turns = [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'assistant', text: 'Hello.' }, { role: 'user', text: '.' }];
    assert.deepEqual(P.splitPriorTurns(turns, { sentContent: '.', hasGreeting: true }), { greeting: 'Hello.', examples: '<START>\n{{user}}: a\n{{char}}: b' });
    assert.deepEqual(P.splitPriorTurns([{ role: 'user', text: '.' }], { sentContent: '.', hasGreeting: true }), { greeting: '', examples: '' });
});

test('Saucepan\'s chat marker and response instructions are not dialogue', () => {
    const turns = [{ role: 'user', text: '[Start a new Chat]' }, { role: 'assistant', text: '*The bell rang.*' }, { role: 'user', text: '.\n\n[ Response Instructions ]\nBe terse.' }];
    assert.deepEqual(P.splitPriorTurns(turns, { sentContent: '.', hasGreeting: true }), { greeting: '*The bell rang.*', examples: '' });
});

test('lore text before the first [Title]: is kept as an untitled chunk (audit M3)', () => {
    assert.deepEqual(P.parseLoreSection('The realm is old.\n\n[Aria]:\nA knight.\n'), [
        { title: '', content: 'The realm is old.' }, { title: 'Aria', content: 'A knight.' },
    ]);
    const p = P.parseSaucepanPayload({ messages: [{ role: 'system', content: '.\n\n[ Roleplay Card ]\nAria.\n\n[ Lore ]\nPreface.\n[Keep]:\nA fortress.' }] });
    assert.deepEqual(p.lore, [{ title: '', content: 'Preface.' }, { title: 'Keep', content: 'A fortress.' }]);
});

test('example turns that are only a bracketed action are dialogue; only [Start a new Chat] is a marker (audit M3)', () => {
    const turns = [
        { role: 'user', text: '[Start a new Chat]' },
        { role: 'user', text: 'Hello?' }, { role: 'assistant', text: '[nods slowly]' },
        { role: 'user', text: '[Waves]' }, { role: 'assistant', text: 'Hi.' },
        { role: 'assistant', text: 'Greeting.' }, { role: 'user', text: '.' },
    ];
    assert.deepEqual(P.splitPriorTurns(turns, { sentContent: '.', hasGreeting: true }), {
        greeting: 'Greeting.',
        examples: '<START>\n{{user}}: Hello?\n{{char}}: [nods slowly]\n<START>\n{{user}}: [Waves]\n{{char}}: Hi.',
    });
});
