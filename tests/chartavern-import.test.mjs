import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv } from './helpers/import-env.mjs';
import { dataJson, promise } from './helpers/sveltekit-pack.mjs';

const env = await installImportEnv();
const provider = (await import('../modules/providers/chartavern/chartavern-provider.js')).default;
await env.initProvider(provider);

const CHARACTER = {
    id: 'CT_1', name: 'Shy Cousin', inChatName: 'Elara', path: 'someone/shy_cousin', tagline: 'Tag line', description: 'notes',
    definition_character_description: 'def', definition_first_message: 'hi', definition_system_prompt: 'sys', tokenTotal: 900, analytics_messages: 5000,
};
const BOOK = { id: 5, name: 'World', scanDepth: 8, entries: [{ id: 1, name: 'City', keys: ['city'], content: 'A city.', constant: false, enabled: true, insertionOrder: 10 }] };
const detail = () => dataJson(['skip', 'skip', {
    character: CHARACTER, authorUserId: 'u1', tags: ['female', 'shy'], likesData: { likeCount: 7 },
    alternativeGreetings: promise(1), lorebook: promise(2),
}], { 1: ['second hello'], 2: BOOK });
const site = (body, status = 200) => env.routes.set('/ct-proxy/', () => new Response(body, { status }));

beforeEach(() => { env.saved.length = 0; env.st.pngCard = null; env.routes.clear(); env.routes.set('/health', () => new Response('{"ok":true}')); });

test('an import carries the tags, other greetings and lorebook the site gives', async () => {
    site(detail());
    const r = await provider.importCharacter('someone/shy_cousin', { path: 'someone/shy_cousin', name: 'Shy Cousin' });
    assert.equal(r.success, true, r.error);
    const d = env.saved[0].data;
    assert.equal(d.name, 'Elara');
    assert.equal(d.description, 'def');
    assert.deepEqual(d.tags, ['female', 'shy']);
    assert.deepEqual(d.alternate_greetings, ['second hello']);
    assert.equal(d.character_book.entries[0].content, 'A city.');
    assert.equal(d.extensions.chartavern.path, 'someone/shy_cousin');
});

test('the lorebook inside the picture wins over the site’s simpler copy', async () => {
    site(detail());
    env.st.pngCard = { data: { name: 'Shy Cousin', character_book: { name: 'Full', entries: [{ keys: ['a'], secondary_keys: ['b'], content: 'x' }] } } };
    await provider.importCharacter('someone/shy_cousin', {});
    assert.equal(env.saved[0].data.character_book.name, 'Full');
});

test('when the site will not give the details, the card inside the picture is used whole', async () => {
    site('<html>down</html>', 503);
    env.st.pngCard = { data: { name: 'Shy Cousin', description: 'from the picture', first_mes: 'hello', tags: ['x'], alternate_greetings: ['b'], extensions: {} } };
    const r = await provider.importCharacter('someone/shy_cousin', { path: 'someone/shy_cousin', name: 'Shy Cousin', id: 'CT_1', tagline: 'T' });
    assert.equal(r.success, true, r.error);
    const d = env.saved[0].data;
    assert.deepEqual([d.description, d.first_mes, d.alternate_greetings], ['from the picture', 'hello', ['b']]);
    assert.equal(d.extensions.chartavern.id, 'CT_1');
});

test('with neither, nothing is written: a blank card is not an import', async () => {
    site('<html>down</html>', 503);
    const r = await provider.importCharacter('someone/shy_cousin', { path: 'someone/shy_cousin', name: 'Shy Cousin', id: 'CT_1' });
    assert.equal(r.success, false);
    assert.equal(env.saved.length, 0);
});

test('link stats and the preview come from the card itself, without a search', async () => {
    site(detail());
    assert.deepEqual(await provider.fetchLinkStats({ fullPath: 'someone/shy_cousin' }), { stat1: 5000, stat2: 7, stat3: 900 });
    const hit = await provider.buildPreviewObject({}, { fullPath: 'someone/shy_cousin' });
    assert.deepEqual([hit.path, hit.name, hit.inChatName, hit.author, hit.totalTokens, hit.tags.length], ['someone/shy_cousin', 'Shy Cousin', 'Elara', 'someone', 900, 2]);
    assert.ok(!env.calls.some(c => c.url.includes('/search/cards')));
});
