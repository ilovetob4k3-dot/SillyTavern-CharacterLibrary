// The shared sheet's tag chips and short lists: pick + / or / − once, then tap tags; 16 tags and
// 5 authors on screen at a time, with ‹ › to page through the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSections } from '../modules/providers/filter-sheet/sheet-sections.js';
import { parseAction, reduceUi } from '../modules/providers/filter-sheet/filter-sheet.js';

const KEYS = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const tags = (n) => Array.from({ length: n }, (_, i) => ({ slug: `t${i}`, label: `Tag ${i}`, count: 1000 - i, place: null }));
const doc = (html) => {
    // a tiny reader for the rendered markup: each chip's data attributes and text
    const chips = [...html.matchAll(/<button type="button" class="fs-tag-chip[^"]*"([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attrs, inner]) => ({
        op: attrs.match(/data-op="([^"]*)"/)?.[1],
        tag: attrs.match(/data-tag="([^"]*)"/)?.[1],
        pend: /data-or-pend=/.test(attrs),
        targetTag: attrs.match(/data-target-tag="([^"]*)"/)?.[1],
        targetGroup: attrs.match(/data-target-group="([^"]*)"/)?.[1],
        pressed: attrs.match(/aria-pressed="([^"]*)"/)?.[1],
        text: inner.replace(/<[^>]+>/g, ''),
    }));
    return { chips, html };
};
const picker = (state, lookups, spec = KEYS) => doc(renderSections([{ type: 'tagPicker', ...spec }], state, lookups));

test('tags show as chips, 16 at a time, with no per-tag + / or / − buttons', () => {
    const { chips, html } = picker({}, { tags: tags(40) });
    assert.equal(chips.length, 16);
    assert.equal(chips[0].text.includes('Tag 0'), true);
    assert.doesNotMatch(html, /fs-tag-op/);
    assert.match(html, /1–16 of 40/);
});

test('one brush picks what a tap does: must have, any of, must not', () => {
    const { html } = picker({}, { tags: tags(3) });
    assert.match(html, /role="radiogroup" aria-label="What a tap does"/);
    for (const label of ['+ Must have', 'or Any of', '− Must not']) assert.match(html, new RegExp(label.replace('+', '\\+')));
    assert.equal(picker({ _ui: { brush: 'minus' } }, { tags: tags(1) }).chips[0].op, 'minus');
    assert.equal(picker({}, { tags: tags(1) }).chips[0].op, 'plus', 'must have is the default');
});

test('a source without any-of groups has no “or” brush', () => {
    const { html } = picker({}, { tags: tags(3) }, { inc: 'tags', exc: 'notTags' });
    assert.doesNotMatch(html, /or Any of/);
    assert.match(html, /\+ Must have/);
});

test('tapping a tag that is already picked clears it, whatever the brush', () => {
    const rows = tags(3);
    rows[0].place = 'inc'; rows[1].place = 'exc'; rows[2].place = 'or';
    const state = { tags: ['t0'], notTags: ['t1'], anyTags: [['t2', 'x']], _ui: { brush: 'minus' } };
    const [a, b, c] = picker(state, { tags: rows }).chips;
    assert.deepEqual([a.op, b.op, c.op], ['plus', 'minus', 'ungroup']);
    assert.deepEqual([a.pressed, b.pressed, c.pressed], ['true', 'true', 'true']);
    assert.match(a.text, /^\+/); assert.match(b.text, /^−/); assert.match(c.text, /^or/);
});

test('with “or”, the first tap waits for a partner, the second makes the group, later taps join it', () => {
    const brush = { brush: 'or' };
    const first = picker({ _ui: brush }, { tags: tags(3) }).chips[0];
    assert.equal(first.op, 'plus'); assert.equal(first.pend, true);

    const second = picker({ tags: ['t0'], _ui: { ...brush, orPending: 't0' } }, { tags: tags(3) }).chips[1];
    assert.deepEqual([second.op, second.targetTag], ['orWith', 't0']);

    const third = picker({ anyTags: [['t0', 't1']], _ui: brush }, { tags: tags(3) }).chips[2];
    assert.deepEqual([third.op, third.targetGroup], ['orWith', '0']);

    // picking “or” again later starts a new group rather than growing the old one
    const fresh = picker({ anyTags: [['t0', 't1']], _ui: { brush: 'or', orFresh: true } }, { tags: tags(3) }).chips[2];
    assert.deepEqual([fresh.op, fresh.pend], ['plus', true]);
});

test('a chip tap reads back as the tag action, with the “or” partner flag', () => {
    const el = { dataset: { fsAction: 'tag', op: 'plus', tag: 't0', orPend: '' } };
    assert.deepEqual(parseAction(el), { type: 'tag', op: 'plus', tag: 't0', pendOr: true });
    assert.deepEqual(parseAction({ dataset: { fsAction: 'brush', value: 'or' } }), { type: 'brush', value: 'or' });
    assert.deepEqual(parseAction({ dataset: { fsAction: 'page', key: 'tags', value: '1', more: 'tags' } }), { type: 'page', key: 'tags', value: 1, more: 'tags' });
});

test('the brush and the page live with the screen, not the search', () => {
    let s = reduceUi({}, { type: 'brush', value: 'minus' });
    assert.equal(s._ui.brush, 'minus');
    s = reduceUi(s, { type: 'brush', value: 'or' });
    assert.equal(s._ui.orFresh, true, 'picking or again starts a new group');
    s = reduceUi(s, { type: 'page', key: 'tags', value: 1 });
    s = reduceUi(s, { type: 'page', key: 'tags', value: 1 });
    assert.equal(s._ui.page.tags, 2);
    s = reduceUi(s, { type: 'page', key: 'tags', value: -1 });
    assert.equal(s._ui.page.tags, 1);
    s = reduceUi(s, { type: 'lookup', key: 'tags', value: 'elf' });
    assert.equal(s._ui.page.tags, 0, 'typing starts the list again from the top');
    assert.equal(reduceUi({}, { type: 'page', key: 'tags', value: -1 })._ui.page.tags, 0, 'never before the first page');
});

test('the pager: page two, the end, and more to fetch from the site', () => {
    const two = picker({ _ui: { page: { tags: 1 } } }, { tags: tags(40) });
    assert.equal(two.chips[0].tag, 't16');
    assert.match(two.html, /17–32 of 40/);

    const end = picker({ _ui: { page: { tags: 2 } } }, { tags: tags(40) });
    assert.equal(end.chips.length, 8);
    assert.match(end.html, /data-fs-action="page" data-key="tags" data-value="1"[^>]*disabled/);

    const more = picker({ _ui: { page: { tags: 2 } } }, { tags: tags(40), tagsMore: 'More tags', tagsTotal: 900 });
    assert.match(more.html, /data-fs-action="page" data-key="tags" data-value="1" data-more="tags"/);
    assert.match(more.html, /33–40 of 900/);

    // a page past what is loaded shows the last loaded one (the site is still sending the next)
    const past = picker({ _ui: { page: { tags: 9 } } }, { tags: tags(40) });
    assert.equal(past.chips[0].tag, 't32');
});

test('authors show 5 at a time, with the same pager', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: `chub/a${i}`, name: `a${i}`, site: 'Chub', count: 50 - i }));
    const html = renderSections([{ type: 'authorPicker', key: 'authors', modeKey: 'authorMode' }], { _ui: { page: { authors: 1 } } }, { authors: rows });
    const shown = [...html.matchAll(/data-op="toggle" data-id="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(shown, ['chub/a5', 'chub/a6', 'chub/a7', 'chub/a8', 'chub/a9']);
    assert.match(html, /6–10 of 12/);
});
