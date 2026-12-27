// Every source takes part in Saved for later: its browse view names the card attribute that holds a
// card's key, that attribute is the one its card markup writes, and its preview offers the save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SOURCES = ['chub', 'janny', 'janitorai', 'wyvern', 'chartavern', 'botbooru', 'datacat', 'pygmalion', 'saucepan', 'cardex'];
const kebab = (s) => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());

for (const id of SOURCES) {
    test(`${id}: the bookmark's key is the attribute its cards carry, and its preview offers the save`, () => {
        const src = readFileSync(new URL(`../modules/providers/${id}/${id}-browse.js`, import.meta.url), 'utf8');
        const attr = src.match(/get savedCardAttr\(\) \{ return '([A-Za-z]+)'; \}/)?.[1];
        assert.ok(attr, 'savedCardAttr is set');
        assert.match(src, new RegExp(`class="\\$\\{cardClass\\}" data-${kebab(attr)}="`), `the card markup writes data-${kebab(attr)}`);
        assert.match(src, new RegExp(`card\\.dataset\\.${attr}\\b`), 'savedPreviewFor reads the same attribute');
        assert.match(src, /savedKeyOf\(hit\) \{ return hit \? .+ : null; \}/);
        assert.match(src, /savedInLibrary\(hit\) \{ return !!hit && is(Char|Post)InLocalLibrary\(hit\); \}/);
        assert.match(src, /BrowseView\.offerSaveInPreview\((row|hit|char|post)\);/, 'the preview offers Save for later as it opens');
    });
}
