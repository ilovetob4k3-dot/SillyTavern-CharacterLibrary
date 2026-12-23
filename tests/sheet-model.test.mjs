import test from 'node:test';
import assert from 'node:assert/strict';
import {
    realChipCount, showClearAll, renderChipStrip, savedTapAction, renderSavedRow, sameState, markSticky,
} from '../modules/providers/filter-sheet/sheet-model.js';

const chip = (id, tone = 'neutral', label = id) => ({ id, label, tone, patch: {} });

test('empty strip shows the default line', () => {
    const html = renderChipStrip([], { defaultLine: 'Newest added · all cards' });
    assert.match(html, /<div class="fs-default-line">Newest added · all cards<\/div>/);
    assert.doesNotMatch(html, /fs-clear-all|fs-edited/);
});

test('chips carry tone, id and a labelled remove button', () => {
    const html = renderChipStrip([chip('tag:elf', 'exclude', 'Elf')], { defaultLine: 'd' });
    assert.match(html, /<span class="fs-chip fs-chip--exclude" data-chip="tag:elf">/);
    assert.match(html, /<button type="button" class="fs-chip-x" data-chip-x="tag:elf" aria-label="Remove Elf">/);
    assert.doesNotMatch(html, /fs-default-line/);
});

test('Clear all leaves sticky chips out: it would not clear them', () => {
    const sticky = (id) => ({ ...chip(id), sticky: true });
    const set = [sticky('nsfw'), sticky('hideOwned')];
    assert.equal(realChipCount(set), 2, 'they still count as filters set');
    assert.equal(showClearAll(set), false);
    assert.doesNotMatch(renderChipStrip(set, { defaultLine: 'd' }), /fs-clear-all/);
    assert.equal(showClearAll([...set, chip('q')]), false);
    assert.equal(showClearAll([...set, chip('q'), chip('sort')]), true);
});

test('markSticky flags the chips whose patch only touches the given keys', () => {
    const c = (id, patch) => ({ id, label: id, tone: 'neutral', patch });
    const chips = [c('hideOwned', { hideOwned: false }), c('q', { q: '' }), c('mixed', { hideOwned: false, q: '' }), c('none', {})];
    const marked = markSticky(chips, ['hideOwned', 'nsfw']);
    assert.deepEqual(marked.map(x => !!x.sticky), [true, false, false, false]);
    assert.equal(chips[0].sticky, undefined, 'the input is left alone');
    assert.deepEqual(markSticky(chips, []).map(x => !!x.sticky), [false, false, false, false]);
});

test('Clear all needs two chips that are not defaults', () => {
    const two = [chip('a'), chip('b'), chip('c', 'default')];
    assert.equal(realChipCount(two), 2);
    assert.equal(showClearAll(two), true);
    assert.match(renderChipStrip(two, { defaultLine: 'd' }), /fs-clear-all/);
    const one = [chip('a'), chip('c', 'default')];
    assert.equal(showClearAll(one), false);
    assert.doesNotMatch(renderChipStrip(one, { defaultLine: 'd' }), /fs-clear-all/);
});

test('an edited saved search shows its name and Update, instead of the default line', () => {
    const html = renderChipStrip([], { defaultLine: 'd', editedName: '<mine>' });
    assert.match(html, /<span class="fs-edited">“&lt;mine&gt;” · edited <button type="button" class="fs-update">Update<\/button><\/span>/);
    assert.doesNotMatch(html, /fs-default-line/);
});

test('chip and default line text is escaped', () => {
    const html = renderChipStrip([chip('"x', 'neutral', '<b>')], { defaultLine: 'd' });
    assert.match(html, /&lt;b&gt;/);
    assert.doesNotMatch(html, /<b>/);
    assert.match(html, /data-chip="&quot;x"/);
    assert.match(renderChipStrip([], { defaultLine: '<i>' }), /&lt;i&gt;/);
});

test('tapping the active, unedited saved search turns it off; otherwise it runs', () => {
    assert.equal(savedTapAction({ tapped: 'a', activeName: 'a', isEdited: false }), 'off');
    assert.equal(savedTapAction({ tapped: 'a', activeName: 'a', isEdited: true }), 'run');
    assert.equal(savedTapAction({ tapped: 'b', activeName: 'a', isEdited: false }), 'run');
});

test('saved row presses only the active entry, keeps order and ends with Save', () => {
    const html = renderSavedRow([{ name: 'x' }, { name: 'y' }], 'y');
    assert.match(html, /data-saved="x" aria-pressed="false">x<\/button>/);
    assert.match(html, /data-saved="y" aria-pressed="true">y<\/button>/);
    assert.ok(html.indexOf('data-saved="x"') < html.indexOf('data-saved="y"'));
    assert.match(html, /<button type="button" class="fs-saved-new">\+ Save<\/button>$/);
});

test('saved row escapes names and works with no entries', () => {
    const html = renderSavedRow([{ name: '"<a>' }], null);
    assert.match(html, /data-saved="&quot;&lt;a&gt;"/);
    assert.doesNotMatch(html, /<a>/);
    assert.match(renderSavedRow([], null), /^<button type="button" class="fs-saved-new">/);
});

test('sameState compares normalised states', () => {
    const normalize = (s) => ({ q: s.q ?? '' });
    assert.equal(sameState({}, { q: '' }, normalize), true);
    assert.equal(sameState({ q: 'a' }, { q: 'b' }, normalize), false);
});
