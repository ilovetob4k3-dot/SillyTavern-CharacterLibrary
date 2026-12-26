// The pieces every filter-sheet source shares: dates, the common sheet actions and chip building.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATE_PRESETS, realDate, dateBounds, dateText, normalizeDate, reduceCommon, chipList, cleanTags, num } from '../modules/providers/filter-sheet/sheet-kit.js';

const KEYS = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const today = new Date('2026-12-26T12:00:00Z');

test('date presets and their bounds; a custom range uses only real dates', () => {
    assert.deepEqual(DATE_PRESETS.map(p => p.value), ['any', 'day', 'week', 'month', 'year', 'custom']);
    assert.equal(realDate('2026-02-30'), false);
    assert.equal(realDate('0002-01-15'), false, 'a year still being typed');
    assert.equal(realDate('2026-02-28'), true);
    assert.deepEqual(dateBounds({ preset: 'week' }, today), { after: '2026-12-19', before: null });
    assert.deepEqual(dateBounds({ preset: 'custom', from: '2026-01-01', to: '2026-13-01' }, today), { after: '2026-01-01', before: null });
    assert.deepEqual(dateBounds({ preset: 'any' }, today), { after: null, before: null });
    assert.equal(dateText('Created', { preset: 'month' }), 'Created past month');
    assert.equal(dateText('Created', { preset: 'custom', from: '2026-01-01', to: '2026-02-01' }), 'Created 2026-01-01 – 2026-02-01');
    assert.equal(dateText('Created', { preset: 'custom', from: '', to: '2026-02-01' }), 'Created until 2026-02-01');
    assert.equal(dateText('Created', { preset: 'any' }), null);
    assert.deepEqual(normalizeDate({ preset: 'nope', from: 5 }), { preset: 'any', from: '', to: '' });
});

test('numbers: a whole number at or above zero, else null', () => {
    assert.deepEqual([num(5), num('12'), num(-1), num('x'), num(null), num(2.7)], [5, 12, null, null, null, 2]);
});

test('tags: strings, each once, at most the limit', () => {
    assert.deepEqual(cleanTags(['1', 2, '1', '', null, 'x'], 3), ['1', '2', 'x']);
    assert.deepEqual(cleanTags('nope'), []);
});

test('the common actions: set a path, toggle, tags with the brush ops, a date, Enter in the tag box', () => {
    const opts = { tagKeys: KEYS, tagFromText: (t) => ({ elf: '25', vampire: '22' })[t.toLowerCase()] ?? null };
    const s0 = { q: '', on: false, tags: [], notTags: [], anyTags: [], created: { preset: 'any', from: '', to: '' } };
    let s = reduceCommon(s0, { type: 'set', key: 'q', value: 'x' }, opts);
    assert.equal(s.q, 'x');
    s = reduceCommon(s, { type: 'toggle', key: 'on' }, opts);
    assert.equal(s.on, true);
    s = reduceCommon(s, { type: 'tag', op: 'plus', tag: '25' }, opts);
    s = reduceCommon(s, { type: 'tag', op: 'orWith', tag: '22', target: { tag: '25' } }, opts);
    assert.deepEqual([s.tags, s.anyTags], [[], [['25', '22']]]);
    s = reduceCommon(s, { type: 'date', key: 'created', part: 'preset', value: 'custom' }, opts);
    s = reduceCommon(s, { type: 'date', key: 'created', part: 'from', value: '2026-01-01' }, opts);
    s = reduceCommon(s, { type: 'date', key: 'created', part: 'preset', value: 'week' }, opts);
    assert.deepEqual(s.created, { preset: 'week', from: '', to: '' });
    const typed = { ...s0, _ui: { text: { tags: 'Elf, -vampire, unknown' } } };
    const e = reduceCommon(typed, { type: 'enter', key: 'tags', value: 'Elf, -vampire, unknown' }, opts);
    assert.deepEqual([e.tags, e.notTags, e._ui.text.tags], [['25'], ['22'], '']);
    assert.equal(reduceCommon(s0, { type: 'enter', key: 'tags', value: 'unknown' }, opts), s0, 'nothing known typed: nothing changes');
    assert.equal(reduceCommon(s0, { type: 'nope' }, opts), undefined, 'not a common action');
});

test('chips: each with an id, label, tone and the patch that takes it off', () => {
    const { chips, add, off } = chipList({ on: true, off: false });
    add('q', '“x”', { q: '' });
    off('on', 'On');
    off('off', 'Off');
    add('tag:1', '+ Elf', { tags: [] }, 'include');
    assert.deepEqual(chips, [
        { id: 'q', label: '“x”', tone: 'neutral', patch: { q: '' } },
        { id: 'on', label: 'On', tone: 'neutral', patch: { on: false } },
        { id: 'tag:1', label: '+ Elf', tone: 'include', patch: { tags: [] } },
    ]);
});
