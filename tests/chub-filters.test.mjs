// Chub's search as one state, and the request it becomes: the site's own filters (sort and direction,
// time, tags with "any of", NSFW / NSFL / NSFW only, language, tokens, AI score, what a card must have,
// forks), with CL's old presets read as sort + time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CHUB_DEFAULT_STATE, normalizeChubState, chubParams, chubChips, reduceChub, chubTagRows, chubAiRatingApplies, chubPresetState,
} from '../modules/providers/chub/chub-filters.js';

const params = (s, ctx = {}) => Object.fromEntries(chubParams(s, { page: 1, ...ctx }));

test('the default: most downloaded this past week, SFW, 50 tokens and up, forks in, a count asked for', () => {
    assert.deepEqual(params(CHUB_DEFAULT_STATE), {
        first: '48', page: '1', nsfw: 'false', nsfl: 'false', include_forks: 'true', venus: 'false', count: 'true',
        sort: 'download_count', max_days_ago: '7', min_tokens: '50',
    });
});

test('tags: must have, any of them, and none of these (with the ones hidden everywhere)', () => {
    const p = params({ ...CHUB_DEFAULT_STATE, tags: ['elf', 'vampire'], notTags: ['gore'], anyTag: true }, { alsoExclude: ['vore', 'gore'] });
    assert.deepEqual([p.topics, p.inclusive_or, p.excludetopics], ['elf,vampire', 'true', 'gore,vore']);
    assert.equal(params({ ...CHUB_DEFAULT_STATE, tags: ['elf'], anyTag: true }).inclusive_or, undefined, 'one tag: nothing to choose between');
});

test('content, NSFL, language, tokens, what a card must have, forks', () => {
    const p = params({
        ...CHUB_DEFAULT_STATE, content: 'nsfwOnly', nsfl: false, language: 'ja', minTokens: null, maxTokens: 4000,
        images: true, lore: true, loreEmbedded: true, loreLinked: true, greetings: true, examples: true, customPrompt: true, expressions: true, forks: false,
    });
    assert.deepEqual([p.nsfw, p.nsfl, p.nsfw_only, p.language, p.min_tokens, p.max_tokens, p.include_forks], ['true', 'false', 'true', 'ja', undefined, '4000', 'false']);
    assert.deepEqual(['require_images', 'require_lore', 'require_lore_embedded', 'require_lore_linked', 'require_alternate_greetings', 'require_example_dialogues', 'require_custom_prompt', 'require_expressions'].map(k => p[k]), Array(8).fill('true'));
    assert.equal(params({ ...CHUB_DEFAULT_STATE, content: 'nsfw' }).nsfl, 'true', 'NSFL comes with NSFW unless switched off');
});

test('sort, direction and time; words drop the time window; Recent hits is Chub’s newcomer list', () => {
    assert.deepEqual(Object.entries(params({ ...CHUB_DEFAULT_STATE, sort: 'star_count', asc: true, days: 30 })).filter(([k]) => ['sort', 'asc', 'max_days_ago'].includes(k)), [['sort', 'star_count'], ['max_days_ago', '30'], ['asc', 'true']]);
    const words = params({ ...CHUB_DEFAULT_STATE, q: 'elf' });
    assert.deepEqual([words.search, words.sort, words.max_days_ago], ['elf', 'download_count', undefined]);
    const hits = params({ ...CHUB_DEFAULT_STATE, sort: 'recent_hits' });
    assert.deepEqual([hits.sort, hits.special_mode], [undefined, 'newcomer']);
    assert.equal(params({ ...CHUB_DEFAULT_STATE, sort: 'default' }).sort, undefined);
});

test('an author: their name, their sort, all of their time', () => {
    const p = params({ ...CHUB_DEFAULT_STATE, sort: 'star_count' }, { author: 'ann', authorSort: 'id' });
    assert.deepEqual([p.username, p.sort, p.max_days_ago], ['ann', 'id', undefined]);
});

test('the AI score only goes with sorts Chub allows it for', () => {
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE, sort: 'trending' }, {}), false);
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE }, {}), false, 'a week or less of time');
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE, days: 30 }, {}), true);
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE, q: 'x' }, {}), true, 'words drop the time window');
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE, sort: 'recent_hits' }, {}), false);
    assert.equal(chubAiRatingApplies({ ...CHUB_DEFAULT_STATE, sort: 'trending' }, { author: 'ann' }), true);
    assert.equal(params({ ...CHUB_DEFAULT_STATE, days: 30, minAiRating: 80 }).min_ai_rating, '80');
    assert.equal(params({ ...CHUB_DEFAULT_STATE, minAiRating: 80 }).min_ai_rating, undefined);
});

test('the old presets read as sort and time', () => {
    assert.deepEqual(chubPresetState('popular_month'), { sort: 'download_count', days: 30 });
    assert.deepEqual(chubPresetState('recent_hits'), { sort: 'recent_hits', days: 0 });
    assert.deepEqual(chubPresetState('newest'), { sort: 'id', days: 30 });
    assert.equal(chubPresetState('nope'), null);
});

test('normalize keeps the known and reports the rest', () => {
    const { state, dropped } = normalizeChubState({ sort: 'bogus', days: 9, content: 'nsfw', language: 'xx', tags: ['Elf', 'elf'], minAiRating: 120, view: 'timeline' });
    assert.deepEqual([state.sort, state.days, state.content, state.language, state.tags, state.minAiRating, state.view], ['download_count', 7, 'nsfw', '', ['elf'], 100, 'timeline']);
    assert.deepEqual(dropped, ['sort', 'time', 'language']);
    assert.deepEqual(Object.keys(normalizeChubState(null).state), Object.keys(CHUB_DEFAULT_STATE));
});

test('chips, with Chub’s defaults marked as defaults', () => {
    const labels = (s, ctx) => chubChips(s, ctx).map(c => [c.label, c.tone]);
    assert.deepEqual(labels(CHUB_DEFAULT_STATE), [['Past week (default)', 'default'], ['SFW only (default)', 'default'], ['Under 50 tokens hidden (default)', 'default']]);
    const s = { ...CHUB_DEFAULT_STATE, q: 'elf', tags: ['elf', 'orc'], notTags: ['gore'], anyTag: true, sort: 'star_count', asc: true, days: 0, content: 'nsfw', nsfl: false, language: 'ja', minTokens: 200, maxTokens: 900, minAiRating: 80, lore: true, forks: false, favorites: true, hideOwned: true };
    assert.deepEqual(labels(s), [
        ['“elf”', 'neutral'], ['+ elf', 'include'], ['+ orc', 'include'], ['Any of the + tags', 'neutral'], ['− gore', 'exclude'],
        ['Stars', 'neutral'], ['Ascending', 'neutral'], ['Any time', 'neutral'], ['NSFW shown', 'neutral'], ['No NSFL', 'neutral'], ['Japanese', 'neutral'],
        ['≥ 200 tokens', 'neutral'], ['≤ 900 tokens', 'neutral'], ['AI score ≥ 80', 'neutral'], ['Has a lorebook', 'neutral'], ['No forks', 'neutral'],
        ['My favorites', 'neutral'], ['Hide owned', 'neutral'],
    ]);
    assert.equal(chubChips({ ...CHUB_DEFAULT_STATE, minAiRating: 80 }).find(c => c.id === 'minAiRating').label, 'AI score ≥ 80 (not with this sort and time)');
});

test('tag chips from Chub’s tag list, those found for typed text first; Enter takes a tag as typed', () => {
    const catalogue = [{ name: 'female', title: 'Female', count: 90000 }, { name: 'fantasy', title: 'Fantasy', count: 120000 }];
    const found = [{ name: 'fangs', title: 'Fangs', count: 300 }];
    assert.deepEqual(chubTagRows({ ...CHUB_DEFAULT_STATE, tags: ['female'] }, catalogue, '', []).map(r => [r.slug, r.label, r.count, r.place]), [['fantasy', 'Fantasy', 120000, null], ['female', 'Female', 90000, 'inc']]);
    assert.deepEqual(chubTagRows(CHUB_DEFAULT_STATE, catalogue, 'fan', found).map(r => r.slug), ['fantasy', 'fangs']);
    const s = reduceChub({ ...CHUB_DEFAULT_STATE, _ui: { text: { tags: 'Monster Girl, -gore' } } }, { type: 'enter', key: 'tags', value: 'Monster Girl, -gore' });
    assert.deepEqual([s.tags, s.notTags], [['monster girl'], ['gore']]);
});

test('Following has its own sort, and its chips name only what filters the feed', () => {
    const { state } = normalizeChubState({ view: 'timeline', timelineSort: 'downloads', days: '30' });
    assert.deepEqual([state.timelineSort, state.days], ['downloads', 30], 'a select sends the days as text');
    assert.equal(normalizeChubState({ timelineSort: 'nope' }).state.timelineSort, 'newest');
    const labels = chubChips({ ...CHUB_DEFAULT_STATE, view: 'timeline', timelineSort: 'rating', tags: ['elf'], content: 'nsfw', lore: true, expressions: true, minAiRating: 80, sort: 'star_count', hideOwned: true }).map(c => c.label);
    assert.deepEqual(labels, ['+ elf', 'Top rated', 'NSFW shown', 'Has a lorebook', 'Hide owned']);
});
