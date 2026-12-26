import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installBrowseEnv } from './helpers/browse-env.mjs';

const env = installBrowseEnv();
const toasts = [];
globalThis.showToast = (message) => toasts.push(message);
await import('../modules/core-api.js');
const { BrowseView } = await import('../modules/providers/browse-view.js');
const { saveSearch, getSearch } = await import('../modules/providers/saved-browse-state.js');
const registry = await import('../modules/providers/provider-registry.js');

const store = { get: (k) => env.store.get(k), set: (k, v) => env.store.set(k, v) };
const normalize = (s) => ({ q: s?.q || '', hideOwned: !!s?.hideOwned });

class Stub extends BrowseView {
    state = normalize({});
    runs = 0;
    sections = [];
    get supportsFilterSheet() { return true; }
    getFilterState() { return { ...this.state }; }
    applyFilterState(state, { run = false } = {}) {
        this.state = { ...state };
        if (run) this.runs++;
        return [];
    }
    getFeatureKeys() { return ['hideOwned']; }
    getSheetSpec() {
        return {
            title: 'Stub filters',
            defaultLine: 'Everything, newest first',
            sections: this.sections,
            reduce: (s) => s,
            normalize,
            chips: (s) => (s.q ? [{ id: 'q', label: s.q, tone: 'neutral', patch: { q: '' } }] : []),
        };
    }
}

let view;
beforeEach(() => {
    env.store.clear();
    toasts.length = 0;
    view = new Stub({ id: 'stub', name: 'Stub' });
});

test('top area holds the saved row, the default line and the result line; no search pill floats over the cards', () => {
    const html = view.renderSheetTopArea();
    for (const part of ['id="stubSheetTop"', 'fs-saved-new', 'Everything, newest first', 'id="stubResultLine"']) {
        assert.ok(html.includes(part), part);
    }
    assert.doesNotMatch(html, /fs-pill|SheetPill/);
    // the old Saved dropdown is gone; the sheet's top area is the only saved-search UI
    assert.equal(view.renderSavedSearchesControl, undefined);
});

test('the phone search bar says what this source searches, or the search in force', () => {
    assert.equal(view.searchBarText(), 'Search Stub');
    view.state = { ...view.state, q: 'dark knight' };
    assert.equal(view.searchBarText(), 'dark knight');
});

test('tapping a saved search runs it, tapping it again turns it off', () => {
    saveSearch(store, 'stub', 'a', { q: 'x' });
    view._onSavedTap('a');
    assert.equal(view.state.q, 'x');
    assert.equal(view._activeSaved, 'a');
    view._onSavedTap('a');
    assert.equal(view.state.q, '');
    assert.equal(view._activeSaved, null);
    assert.equal(view.runs, 2);
    assert.deepEqual(toasts, ['Showing “a”', '“a” off']);
});

test('an edited saved search re-runs instead of turning off', () => {
    saveSearch(store, 'stub', 'a', { q: 'x' });
    view._onSavedTap('a');
    assert.equal(view._isEdited(), false);
    view.state = normalize({ q: 'y' });
    assert.equal(view._isEdited(), true);
    view._onSavedTap('a');
    assert.equal(view.state.q, 'x');
    assert.equal(view._activeSaved, 'a');
});

test('inside an open sheet with edits not yet committed, tapping the running saved search re-runs it', () => {
    saveSearch(store, 'stub', 'a', { q: 'x' });
    view._onSavedTap('a');
    assert.equal(view._activeSaved, 'a');
    // the sheet's working copy differs; the filters in force are still the saved search
    view._sheet = { isOpen: () => true, state: { q: 'typed in the sheet', hideOwned: false }, reload() {}, refresh() {} };
    assert.equal(view._isEdited(), true);
    view._onSavedTap('a');
    assert.equal(view._activeSaved, 'a', 'not turned off');
    assert.equal(view.state.q, 'x');
    assert.equal(view.runs, 2);
    assert.deepEqual(toasts, ['Showing “a”', 'Showing “a”']);
    view._sheet = null;
});

test('the registry reports whether the active source has the sheet', async () => {
    let sheet = false;
    registry.registerProvider({
        id: 'stubreg', name: 'Stub', renderFilterBar: () => '', renderView: () => '', activate() {}, deactivate() {},
        browseView: { get supportsFilterSheet() { return sheet; } },
    });
    await registry.activateProvider('stubreg', env.fakeEl(), env.fakeEl());
    assert.equal(registry.activeProviderHasFilterSheet(), false);
    sheet = true;
    assert.equal(registry.activeProviderHasFilterSheet(), true);
    assert.equal(registry.default.activeProviderHasFilterSheet(), true);
});

test('chip ✕ merges its patch; Clear all and Reset keep the Features keys', () => {
    saveSearch(store, 'stub', 'a', { q: 'x', hideOwned: false });
    view._onSavedTap('a');
    view.state = { q: 'x', hideOwned: true };
    view._removeChip('q');
    assert.deepEqual(view.state, { q: '', hideOwned: true });

    view.state = { q: 'z', hideOwned: true };
    view._clearAll();
    assert.deepEqual(view.state, { q: '', hideOwned: true });
    assert.equal(view._activeSaved, 'a', 'Clear all keeps the saved search, which now shows as edited');
    assert.equal(view._isEdited(), true);

    view.state = { q: 'z', hideOwned: true };
    assert.deepEqual(view._resetState(), { q: '', hideOwned: true });
    assert.equal(view._activeSaved, null);
});

test('no Clear all when the only chips set are Features it would keep', () => {
    view.getFeatureKeys = () => ['hideOwned', 'spicy'];
    const spec = view.getSheetSpec();
    view.getSheetSpec = () => ({
        ...spec,
        chips: (s) => [
            ...(s.q ? [{ id: 'q', label: s.q, tone: 'neutral', patch: { q: '' } }] : []),
            ...(s.sort ? [{ id: 'sort', label: s.sort, tone: 'neutral', patch: { sort: '' } }] : []),
            ...(s.hideOwned ? [{ id: 'hideOwned', label: 'Hide owned', tone: 'neutral', patch: { hideOwned: false } }] : []),
            ...(s.spicy ? [{ id: 'spicy', label: 'Spicy', tone: 'neutral', patch: { spicy: false } }] : []),
        ],
    });
    view.state = { q: '', hideOwned: true, spicy: true };
    const html = view.renderSheetTopArea();
    assert.match(html, /Hide owned/);
    assert.doesNotMatch(html, /fs-clear-all/);
    assert.equal(view._sheetTopContent().filterCount, 2, 'the Filters count still counts them');
    view.state = { q: 'x', hideOwned: true, spicy: true };
    assert.doesNotMatch(view.renderSheetTopArea(), /fs-clear-all/);
    view.state = { q: 'x', sort: 'top', hideOwned: true, spicy: true };
    assert.match(view.renderSheetTopArea(), /fs-clear-all/);
});

test('Undo after Delete does not overwrite a newer search of the same name', () => {
    let undo;
    view._showUndoToast = (message, fn) => { undo = fn; };
    saveSearch(store, 'stub', 'a', { q: 'old' });
    view._deleteSaved('a');
    assert.equal(getSearch(store, 'stub', 'a'), null);
    undo();
    assert.equal(getSearch(store, 'stub', 'a').state.q, 'old');

    view._deleteSaved('a');
    saveSearch(store, 'stub', 'a', { q: 'new' });
    undo();
    assert.equal(getSearch(store, 'stub', 'a').state.q, 'new');
    assert.equal(toasts.at(-1), 'A search named “a” exists now; Undo skipped');
});

test('Update with current filters can be undone, unless the search changed again since', () => {
    const undos = [];
    view._showUndoToast = (message, fn) => undos.push([message, fn]);
    saveSearch(store, 'stub', 'a', { q: 'old' });
    const before = getSearch(store, 'stub', 'a');
    view.state = normalize({ q: 'new' });
    assert.equal(view._saveSearchAs('a', true), 'saved');
    assert.equal(getSearch(store, 'stub', 'a').state.q, 'new');
    assert.equal(undos.length, 1);
    assert.equal(undos[0][0], 'Updated “a”');
    undos[0][1]();
    assert.deepEqual(getSearch(store, 'stub', 'a'), before, 'back exactly as it was stored');

    view.state = normalize({ q: 'newer' });
    view._saveSearchAs('a', true);
    saveSearch(store, 'stub', 'a', { q: 'newest' }); // changed again before Undo
    undos[1][1]();
    assert.equal(getSearch(store, 'stub', 'a').state.q, 'newest');
    assert.equal(toasts.at(-1), '“a” has changed since; Undo skipped');
});

test('saving under a new name offers no Undo', () => {
    let undo = null;
    view._showUndoToast = (message, fn) => { undo = fn; };
    view.state = normalize({ q: 'x' });
    assert.equal(view._saveSearchAs('fresh'), 'saved');
    assert.equal(undo, null);
    assert.equal(toasts.at(-1), 'Saved “fresh”');
});

test('sheet options: sections may be a function, a saved run reloads the sheet, rows are listed', () => {
    saveSearch(store, 'stub', 'a', { q: 'x' });
    view.sections = (state) => [{ type: state.q ? 'with-words' : 'plain' }];
    const calls = [];
    const sheet = {
        opts: {}, state: null,
        isOpen: () => true,
        reload: () => calls.push(['reload', view.state.q]),
        refresh: () => {},
    };
    const opts = view._sheetOptions(view.getSheetSpec(), () => sheet);
    assert.equal(opts.id, 'stubFilterSheet');
    assert.deepEqual(opts.sections, [{ type: 'plain' }]);
    opts.onSavedRun('a');
    assert.deepEqual(calls, [['reload', 'x']]);
    assert.deepEqual(opts.sections, [{ type: 'with-words' }]);
    assert.deepEqual(opts.lookups(view.state).saved, [{ name: 'a', summary: 'x', active: true }]);
});

test('openFilterSheet builds the sheet and keeps a sections function live', async () => {
    const { FilterSheet } = await import('../modules/providers/filter-sheet/filter-sheet.js');
    const open = FilterSheet.prototype.open;
    FilterSheet.prototype.open = function () {};
    try {
        for (const sections of [(state) => [{ type: state.q || 'plain' }], [{ type: 'plain' }]]) {
            view.sections = sections;
            view.state = normalize({});
            view._sheet = null;
            view.openFilterSheet();
            assert.deepEqual(view._sheet.opts.sections, [{ type: 'plain' }]);
            view.state = normalize({ q: 'words' });
            assert.equal(view._sheet.opts.sections[0].type, typeof sections === 'function' ? 'words' : 'plain');
        }
    } finally {
        FilterSheet.prototype.open = open;
    }
});

test("the result line has a Refresh button that presses the source's own", () => {
    assert.match(view.renderSheetTopArea(), /<button type="button" class="fs-refresh" aria-label="Refresh"/);
    let clicks = 0;
    env.elements.set('stubRefreshBtn', { click: () => clicks++ });
    Object.defineProperty(view, 'mobileFilterIds', { value: { refresh: 'stubRefreshBtn' } });
    view._refresh();
    env.elements.delete('stubRefreshBtn');
    assert.equal(clicks, 1);
});
