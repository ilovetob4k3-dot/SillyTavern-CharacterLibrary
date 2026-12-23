// The Update button's path: an older helper copies the new files, SillyTavern restarts, the new
// index.js loads. These run copies of the real plugin in temp folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, copyPlugin, loadPluginFrom, tempDir } from './helpers/plugin-harness.mjs';

const SIBLINGS = ['janitor-lore.js', 'jiuguan-webview.js', 'saucepan-lore.js'];
const CHAR = '11111111-2222-3333-4444-555555555555';

test('index.js still loads when an older update copied only index.js and package.json', async () => {
    // What a 1.12.x helper's Update leaves behind: its list was package.json and index.js only.
    const dir = copyPlugin(join(tempDir(), 'cl-helper'), ['index.js', 'package.json']);
    const { routes } = await loadPluginFrom(dir);

    const health = await call(routes, 'GET /health');
    assert.equal(health.body.ok, true);
    assert.equal(health.body.incomplete, true);
    assert.deepEqual([...health.body.missing].sort(), SIBLINGS);

    // The features that need the missing files say what to do instead of failing obscurely.
    const lore = await call(routes, 'POST /janitorai-lore-capture', { body: { characterId: CHAR, managed: true } });
    assert.equal(lore.status, 503);
    assert.match(lore.body.error, /incomplete/i);
    assert.match(lore.body.error, /Update/);
    assert.equal(lore.body.incomplete, true);

    const sp = await call(routes, 'POST /saucepan-capture', {
        body: { companionId: 'abcdef12', endpoint: 'https://x.example', captureKey: 'k'.repeat(16), readKey: 'r'.repeat(16) },
    });
    assert.equal(sp.status, 503);
    assert.match(sp.body.error, /saucepan-lore\.js/);

    // Routes that need none of them keep working (the Update button among them).
    assert.equal(typeof routes['POST /self-update'], 'function');
});

test('a complete install reports incomplete: false', async () => {
    const dir = copyPlugin(join(tempDir(), 'cl-helper'));
    const { routes } = await loadPluginFrom(dir);
    const health = await call(routes, 'GET /health');
    assert.equal(health.body.incomplete, false);
    assert.deepEqual(health.body.missing, []);
});

/** An installed helper plus a CL checkout whose bundle has one module the installed one lacks. */
function setup() {
    const root = tempDir();
    const installed = copyPlugin(join(root, 'plugins', 'cl-helper'));
    const ext = join(root, 'user', 'extensions');
    const bundle = copyPlugin(join(ext, 'SillyTavern-CharacterLibrary', 'extras', 'cl-helper'));
    const pkg = JSON.parse(readFileSync(join(bundle, 'package.json'), 'utf8'));
    writeFileSync(join(bundle, 'package.json'), JSON.stringify({ ...pkg, version: '9.9.9' }, null, 4));
    writeFileSync(join(bundle, 'new-module.js'), 'export const added = true;\n');
    writeFileSync(join(bundle, 'README.md'), '# not plugin code\n');
    mkdirSync(join(bundle, 'test'));
    writeFileSync(join(bundle, 'test', 'x.test.mjs'), '// not shipped\n');
    const user = { profile: { admin: true }, directories: { extensions: ext } };
    return { installed, bundle, user };
}

test('self-update copies every .js file and package.json of the bundle, nothing else', async () => {
    const { installed, user } = setup();
    const { routes } = await loadPluginFrom(installed);

    const r = await call(routes, 'POST /self-update', { user });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.version, '9.9.9');
    assert.deepEqual([...r.body.written].sort(), ['index.js', ...SIBLINGS, 'new-module.js', 'package.json'].sort());
    assert.equal(readFileSync(join(installed, 'new-module.js'), 'utf8'), 'export const added = true;\n');
    assert.equal(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version, '9.9.9');
    assert.equal(existsSync(join(installed, 'README.md')), false);
    assert.equal(existsSync(join(installed, 'test')), false);
});

test('self-update-plan lists what an Update would copy, with sizes, and writes nothing', async () => {
    const { installed, bundle, user } = setup();
    const { routes } = await loadPluginFrom(installed);

    const r = await call(routes, 'GET /self-update-plan', { user });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.version, '9.9.9');
    assert.deepEqual(r.body.files.map(f => f.name), ['index.js', ...SIBLINGS, 'new-module.js', 'package.json'].sort());
    const nm = r.body.files.find(f => f.name === 'new-module.js');
    assert.equal(nm.bytes, Buffer.byteLength(readFileSync(join(bundle, 'new-module.js'))));
    assert.equal(existsSync(join(installed, 'new-module.js')), false);

    const anon = await call(routes, 'GET /self-update-plan', { user: { profile: { admin: false }, directories: user.directories } });
    assert.equal(anon.status, 403);
});
