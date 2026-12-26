import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();
await import('../modules/core-api.js');
const { TAG_MAP, resolveTagNames, searchKeyFrom } = await import('../modules/providers/janny/janny-api.js');

// Read from the site's own filter list on 2026-12-26. Everything from 49 up was wrong here before,
// so an imported card could be tagged Action when the site said Dead Dove.
test('tag numbers carry the names JannyAI gives them', () => {
    assert.deepEqual(resolveTagNames([1, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 60]),
        ['Male', 'MLM', 'WLW', 'Dead Dove', 'Fluff', 'Horror', 'Comedy', 'Furry', 'FemPov', 'MalePov', 'Switch', 'Trans', 'Sci-Fi']);
    assert.equal(new Set(Object.values(TAG_MAP)).size, Object.keys(TAG_MAP).length);
    assert.deepEqual(resolveTagNames([999]), ['Tag 999']);
});

test('the search key is found whichever quotes the site’s build uses', () => {
    const key = 'ab12'.repeat(16);
    for (const q of ['"', "'", '`']) assert.equal(searchKeyFrom(`const a=1,k=${q}${key}${q};`), key);
    assert.equal(searchKeyFrom(`"${key}ff"`), null);
    assert.equal(searchKeyFrom('nothing'), null);
});
