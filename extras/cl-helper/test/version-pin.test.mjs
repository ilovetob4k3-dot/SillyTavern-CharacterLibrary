// cl-helper's version must change whenever its code does: CL decides "update available" by
// comparing versions, so a code change under an old number never reaches anyone's helper.
// version-pin.json pins the version to a hash of the plugin's files; change one, change both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../', import.meta.url));
const PIN = new URL('./version-pin.json', import.meta.url);

const INSTALLED = (name) => name === 'package.json' || /^[A-Za-z0-9][\w.-]*\.js$/.test(name);

/** Hash of the files /self-update installs, given as name -> text, in name order. */
function hashFiles(files) {
    const h = createHash('sha256');
    // Line endings normalised, so a Windows checkout hashes the same.
    for (const name of Object.keys(files).sort()) h.update(`${name}\0${files[name].replace(/\r\n/g, '\n')}\0`);
    return h.digest('hex');
}

/** The files /self-update installs (package.json and every top-level .js file), hashed in name order. */
function pluginHash(dir = DIR) {
    const names = readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && INSTALLED(e.name)).map(e => e.name);
    return hashFiles(Object.fromEntries(names.map(n => [n, readFileSync(join(dir, n), 'utf8')])));
}

const git = (...args) => execFileSync('git', ['-C', DIR, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** The released cl-helper (GitHub main, which Update installs from): { version, sha256 }, or null if unknown here. */
function released() {
    for (const ref of ['origin/main', 'upstream/main']) {
        try {
            const prefix = git('rev-parse', '--show-prefix').trim();
            const names = git('ls-tree', '--full-tree', '--name-only', `${ref}:${prefix}`).split('\n').filter(INSTALLED);
            if (!names.includes('package.json')) continue;
            const files = Object.fromEntries(names.map(n => [n, git('show', `${ref}:${prefix}${n}`)]));
            return { ref, version: JSON.parse(files['package.json']).version, sha256: hashFiles(files) };
        } catch { /* no git, or no such ref here */ }
    }
    return null;
}

test('cl-helper code and version change together', () => {
    const pin = JSON.parse(readFileSync(PIN, 'utf8'));
    const version = JSON.parse(readFileSync(join(DIR, 'package.json'), 'utf8')).version;
    const sha256 = pluginHash();
    if (sha256 === pin.sha256 && version === pin.version) return;
    const repin = `Then set extras/cl-helper/test/version-pin.json to {"version": "${version}", "sha256": "${sha256}"}.`;
    assert.fail(version === pin.version
        ? `cl-helper's files changed but its version is still ${version}. Bump "version" in extras/cl-helper/package.json `
            + '(every cl-helper change gets a new version, or CL never offers the update). ' + repin.replace(version, '<new version>').replace(sha256, '<the hash this test prints after the bump>')
        : `cl-helper is now ${version} (pinned: ${pin.version}). ${repin}`);
});

// The pin alone can be re-pinned without a bump. What users already have cannot: a version that
// is on GitHub's main branch must keep exactly those files.
test('a version already released keeps the files it was released with', (t) => {
    const out = released();
    if (!out) return t.skip('no git checkout with origin/main here');
    const version = JSON.parse(readFileSync(join(DIR, 'package.json'), 'utf8')).version;
    if (version !== out.version) return;
    assert.equal(pluginHash(), out.sha256,
        `cl-helper ${version} is already released (${out.ref}) with other files. Bump "version" in extras/cl-helper/package.json and re-pin.`);
});
