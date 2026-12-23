import test from 'node:test';
import assert from 'node:assert/strict';
import { tagPlace, applyTagOp, orTargets } from '../modules/providers/filter-sheet/tag-groups.js';

const keys = { inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const empty = () => ({ tags: [], notTags: [], anyTags: [], q: 'keep' });

// Freezes the input so any mutation throws.
function freeze(o) {
    Object.values(o).forEach(v => { if (v && typeof v === 'object') freeze(v); });
    return Object.freeze(o);
}
const run = (state, op, tag, target, opts) => applyTagOp(freeze(state), keys, { op, tag, target }, opts);
const next = (...args) => run(...args).state;

const trio = () => ({ ...empty(), anyTags: [['knight', 'elf', 'royalty']] });

test('plus then orWith a tag makes a group; orWith a group extends it', () => {
    let s = next(empty(), 'plus', 'knight');
    assert.deepEqual(s.tags, ['knight']);
    s = next(s, 'orWith', 'elf', { tag: 'knight' });
    assert.deepEqual(s.anyTags, [['knight', 'elf']]);
    assert.deepEqual(s.tags, []);
    s = next(s, 'orWith', 'royalty', { group: 0 });
    assert.deepEqual(s.anyTags, [['knight', 'elf', 'royalty']]);
    assert.equal(s.q, 'keep');
});

test('ungrouping drops the tag, and a group of one becomes a must-have', () => {
    let s = next(trio(), 'ungroup', 'royalty');
    s = next(s, 'ungroup', 'elf');
    assert.deepEqual(s.tags, ['knight']);
    assert.deepEqual(s.anyTags, []);
    assert.equal(tagPlace(s, keys, 'elf'), null);
});

test('or on a grouped tag ungroups it; on an ungrouped tag it changes nothing', () => {
    assert.deepEqual(next(trio(), 'or', 'royalty').anyTags, [['knight', 'elf']]);
    const s = { ...empty(), tags: ['elf'] };
    assert.deepEqual(next(s, 'or', 'elf'), s);
});

test('minus moves a grouped tag to must-not', () => {
    const s = next(trio(), 'minus', 'elf');
    assert.deepEqual(s.notTags, ['elf']);
    assert.deepEqual(s.anyTags, [['knight', 'royalty']]);
});

test('plus and minus toggle off, and move between each other', () => {
    let s = next(empty(), 'plus', 'elf');
    s = next(s, 'minus', 'elf');
    assert.deepEqual([s.tags, s.notTags], [[], ['elf']]);
    s = next(s, 'minus', 'elf');
    assert.deepEqual(s.notTags, []);
    s = next(next(s, 'plus', 'elf'), 'plus', 'elf');
    assert.deepEqual(s.tags, []);
});

test('orWith keeps the chosen group when moving the tag collapses an earlier one', () => {
    const s = { ...empty(), anyTags: [['a', 'b'], ['c', 'd']] };
    const out = next(s, 'orWith', 'a', { group: 1 });
    assert.deepEqual(out.anyTags, [['c', 'd', 'a']]);
    assert.deepEqual(out.tags, ['b']);
});

test('orWith a target that is not there changes nothing', () => {
    const s = { ...empty(), tags: ['elf'], anyTags: [['a', 'b']] };
    for (const target of [{ group: 5 }, { tag: 'nope' }, { tag: 'knight' }, undefined]) {
        assert.deepEqual(next(s, 'orWith', 'knight', target), s);
    }
    assert.deepEqual(next(s, 'orWith', 'a', { group: 0 }), s);
});

test('the 21st tag is refused, counting every place', () => {
    const many = (p, n) => Array.from({ length: n }, (_, i) => p + i);
    const s = { ...empty(), tags: many('i', 10), notTags: many('e', 5), anyTags: [many('g', 5)] };
    for (const [op, target] of [['plus'], ['minus'], ['orWith', { group: 0 }], ['orWith', { tag: 'i0' }]]) {
        const r = run(structuredClone(s), op, 'new', target);
        assert.equal(r.error, 'max');
        assert.deepEqual(r.state, s);
    }
    // Moving and removing never error.
    for (const [op, tag] of [['minus', 'i0'], ['plus', 'i0'], ['ungroup', 'g0']]) {
        assert.equal(run(structuredClone(s), op, tag).error, undefined);
    }
    assert.equal(run(empty(), 'plus', 'a', undefined, { max: 0 }).error, 'max');
});

test('tagPlace names where a tag is', () => {
    const s = { tags: ['a'], notTags: ['b'], anyTags: [['c', 'd']] };
    assert.deepEqual(['a', 'b', 'd', 'z'].map(t => tagPlace(s, keys, t)), ['inc', 'exc', 'or', null]);
});

test('orTargets offers other groups and other must-have tags', () => {
    const s = { tags: ['mage', 'elf'], notTags: [], anyTags: [['knight', 'royalty'], ['elf', 'orc']] };
    assert.deepEqual(orTargets(s, keys, 'elf'), [
        { label: 'knight or royalty', target: { group: 0 } },
        { label: 'mage', target: { tag: 'mage' } },
    ]);
});

test('other state keys work, and missing lists count as empty', () => {
    const sp = { inc: 'tags', exc: 'excludedTags', groups: 'anyTags' };
    const { state } = applyTagOp({}, sp, { op: 'minus', tag: 'x' });
    assert.deepEqual(state, { tags: [], excludedTags: ['x'], anyTags: [] });
});

test('dropGroup removes that whole group and nothing else', () => {
    const s = { ...empty(), tags: ['mage'], anyTags: [['a', 'b'], ['c', 'd']] };
    const out = next(s, 'dropGroup', undefined, { group: 0 });
    assert.deepEqual(out.anyTags, [['c', 'd']]);
    assert.deepEqual(out.tags, ['mage']);
    for (const target of [{ group: 5 }, undefined]) assert.equal(run(structuredClone(s), 'dropGroup', undefined, target).state.anyTags.length, 2);
});
