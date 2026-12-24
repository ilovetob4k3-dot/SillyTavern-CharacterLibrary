// Replace's delete keeps a copy of the old card file, so a Replace whose new card is never
// written can put the old one back.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
const log = [];
let importFails = false;
let fileThere = true;
globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith('/characters/')) {
        log.push(`copy ${decodeURIComponent(url.slice('/characters/'.length))}`);
        return fileThere ? new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }) : new Response('', { status: 404 });
    }
    if (url === '/api/characters/import') {
        const file = init.body?.get?.('avatar');
        log.push(`import ${file?.name} ${init.headers?.['X-CSRF-Token']} as ${init.body?.get?.('preserved_name')}`);
        return importFails ? new Response('disk full', { status: 500 }) : new Response(JSON.stringify({ file_name: 'Red Hood' }), { status: 200 });
    }
    return new Response('', { status: 404 });
};
window.getCSRFToken = () => 'csrf';
window.deleteCharacter = async (c, chats) => { log.push(`delete ${c.avatar} chats=${chats}`); return true; };
window.fetchAndAddCharacter = async (avatar) => { log.push(`refresh ${avatar}`); };

const { deleteCharacterForReplace } = await import('../modules/core-api.js');

beforeEach(() => { log.length = 0; importFails = false; fileThere = true; });

test('the old card file is copied before the delete, and chats are kept', async () => {
    const g = await deleteCharacterForReplace({ avatar: 'Red Hood.png' });
    assert.equal(g.deleted, true);
    assert.deepEqual(log, ['copy Red Hood.png', 'delete Red Hood.png chats=false']);
});

test('restore puts the copy back under its own file name and refreshes the library', async () => {
    const g = await deleteCharacterForReplace({ avatar: 'Red Hood.png' });
    assert.equal(await g.restore(), true);
    assert.deepEqual(log.slice(2), ['import Red Hood.png csrf as Red Hood.png', 'refresh Red Hood.png']);
    assert.equal(await g.restore(), false, 'only once');
});

test('a copy that could not be read, or an import that fails, restores nothing and says so', async () => {
    fileThere = false;
    const a = await deleteCharacterForReplace({ avatar: 'Gone.png' });
    assert.equal(await a.restore(), false);
    fileThere = true;
    importFails = true;
    const b = await deleteCharacterForReplace({ avatar: 'Red Hood.png' });
    assert.equal(await b.restore(), false);
});

test('a delete that failed has nothing to restore', async () => {
    window.deleteCharacter = async () => false;
    try {
        const g = await deleteCharacterForReplace({ avatar: 'Red Hood.png' });
        assert.equal(g.deleted, false);
        assert.equal(await g.restore(), false);
        assert.ok(!log.some(l => l.startsWith('import')));
    } finally {
        window.deleteCharacter = async (c, chats) => { log.push(`delete ${c.avatar} chats=${chats}`); return true; };
    }
});
