// The path JanitorAI's character search asks for: its panel's filters and the ones its API takes besides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

installBrowseEnv();
await import('../modules/core-api.js');
const { hampterSearchPath, HAMPTER_SORTS } = await import('../modules/providers/janitorai/janitorai-api.js');

const q = (path) => new URLSearchParams(path.split('?')[1]);

test('browse: sort, availability, words, tags to have and to leave out, creators’ tags, one bound each, proxy', () => {
    const p = q(hampterSearchPath({ sort: 'created', page: 2, search: 'elf', mode: 'nsfw', tagIds: [7], excludeTagIds: [1], customTags: ['yandere'], excludeCustomTags: ['ntr'], messages: 500, messagesMode: 'gte', tokens: 2000, tokensMode: 'lte', proxy: true }));
    assert.deepEqual(Object.fromEntries([...p.keys()].map(k => [k, p.getAll(k)])), {
        page: ['2'], sort: ['created'], mode: ['nsfw'], search: ['elf'], 'tag_id[]': ['7'], 'excluded_tag_id[]': ['1'],
        'custom_tags[]': ['yandere'], 'excluded_custom_tags[]': ['ntr'], messages: ['500'], messages_mode: ['gte'], tokens: ['2000'], tokens_mode: ['lte'], is_proxy_enabled: ['true'],
    });
});

test('the two sorts the site accepts without showing them are kept; an unknown one is Popular', () => {
    assert.ok(HAMPTER_SORTS.includes('created') && HAMPTER_SORTS.includes('random'));
    assert.equal(q(hampterSearchPath({ sort: 'bogus' })).get('sort'), 'popular');
});

test('the Following feed: availability and the page only', () => {
    const p = q(hampterSearchPath({ following: true, sort: 'latest', mode: 'all', tagIds: [7], customTags: ['x'], tokens: 9 }));
    assert.deepEqual([...p.keys()].sort(), ['following', 'language', 'mode', 'page']);
});
