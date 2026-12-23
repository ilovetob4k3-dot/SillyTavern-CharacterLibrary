// cl-helper's version must change whenever its code does: CL decides "update available" by
// comparing versions, so a code change under an old number never reaches anyone's helper.
// version-pin.json pins the version to a hash of the plugin's files; change one, change both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../', import.meta.url));
const PIN = new URL('./version-pin.json', import.meta.url);

/** The files /self-update installs (package.json and every top-level .js file), hashed in name order. */
function pluginHash(dir = DIR) {
    const names = readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isFile() && (e.name === 'package.json' || /^[A-Za-z0-9][\w.-]*\.js$/.test(e.name)))
        .map(e => e.name).sort();
    const h = createHash('sha256');
    // Line endings normalised, so a Windows checkout hashes the same.
    for (const name of names) h.update(`${name}\0${readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n')}\0`);
    return h.digest('hex');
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
