import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSavedList, SAVED_EMPTY_TEXT } from '../modules/providers/saved-searches-view.js';

test('saved list escapes names', () => {
    const html = renderSavedList([{ name: '<b>&"x', savedAt: '', state: {} }], 'saucepan');
    assert.ok(html.includes('&lt;b&gt;&amp;&quot;x'));
    assert.ok(html.includes('data-saved="&lt;b&gt;&amp;&quot;x"'));
    assert.equal(html.includes('<b>'), false);
});

test('empty list shows the empty text', () => {
    assert.equal(SAVED_EMPTY_TEXT, 'No saved searches yet. Set up a search, name it below and save it.');
    assert.ok(renderSavedList([], 'cardex').includes(SAVED_EMPTY_TEXT));
});

test('one run and one delete button per entry', () => {
    const html = renderSavedList([{ name: 'a' }, { name: 'b' }], 'cardex');
    assert.equal(html.match(/browse-saved-run/g).length, 2);
    assert.equal(html.match(/browse-saved-delete/g).length, 2);
});
