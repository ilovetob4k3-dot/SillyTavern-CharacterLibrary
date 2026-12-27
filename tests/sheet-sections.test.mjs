import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSections } from '../modules/providers/filter-sheet/sheet-sections.js';

const one = (section, state = {}, lookups = {}) => renderSections([section], state, lookups);
/** The opening tags that hold every one of the given substrings. */
const tags = (html, ...parts) => (html.match(/<[a-z][^>]*>/g) || []).filter(t => parts.every(p => t.includes(p)));
const tagOf = (html, ...parts) => {
    const found = tags(html, ...parts);
    assert.equal(found.length, 1, `expected one tag with ${parts.join(' ')}, got ${found.length}`);
    return found[0];
};
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('search: box carries set and key, with a clear button once typed', () => {
    const section = { type: 'search', key: 'q', placeholder: 'Search cards' };
    const empty = one(section, { q: '' });
    const input = tagOf(empty, '<input');
    assert.match(input, /data-fs-action="set" data-key="q"/);
    assert.match(input, /placeholder="Search cards"/);
    assert.match(input, /data-fs-submit="1"/, 'Enter in the box shows the results');
    assert.doesNotMatch(empty, /Clear search/);
    const typed = one(section, { q: 'elf' });
    assert.match(tagOf(typed, '<input'), /value="elf"/);
    assert.match(tagOf(typed, 'aria-label="Clear search"'), /data-fs-action="set" data-key="q" data-value=""/);
});

test('segmented: pressed option and help line', () => {
    const html = one({ type: 'segmented', key: 'mode', options: [{ value: 'fts', label: 'Text' }, { value: 'semantic', label: 'Semantic' }], help: s => `help for ${s.mode}` }, { mode: 'semantic' });
    assert.match(tagOf(html, 'data-value="semantic"'), /data-fs-action="set" data-key="mode".*aria-pressed="true"/);
    assert.match(tagOf(html, 'data-value="fts"'), /aria-pressed="false"/);
    assert.match(text(html), /help for semantic/);
});

test('select: selected option, help, note and disabled', () => {
    const section = { type: 'select', key: 'sort', label: 'Sort by', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], help: () => 'some help', disabled: s => s.locked, note: s => s.locked ? 'locked note' : '' };
    const open = one(section, { sort: 'b' });
    assert.match(tagOf(open, '<select'), /data-fs-action="set" data-key="sort"/);
    assert.doesNotMatch(tagOf(open, '<select'), / disabled/);
    assert.match(tagOf(open, 'value="b"'), / selected/);
    assert.match(text(open), /Sort by.*some help/);
    assert.doesNotMatch(open, /locked note/);
    const locked = one(section, { sort: 'b', locked: true });
    assert.match(tagOf(locked, '<select'), / disabled/);
    assert.match(text(locked), /locked note/);
});

test('switches: role, checked state and hint', () => {
    const html = one({ type: 'switches', items: [{ key: 'hideForks', label: 'Hide forks', hint: 'Copies of a card already listed' }, { key: 'x', label: 'X' }] }, { hideForks: true });
    assert.match(tagOf(html, 'data-key="hideForks"'), /role="switch" aria-checked="true" data-fs-action="toggle"/);
    assert.match(tagOf(html, 'data-key="x"'), /aria-checked="false"/);
    assert.match(text(html), /Hide forks Copies of a card already listed/);
});

test('chipToggles: pressed follows the state', () => {
    const html = one({ type: 'chipToggles', items: [{ key: 'music', label: 'Music' }, { key: 'playbooks', label: 'Playbooks' }] }, { music: true });
    assert.match(tagOf(html, 'data-key="music"'), /data-fs-action="toggle".*aria-pressed="true"/);
    assert.match(tagOf(html, 'data-key="playbooks"'), /aria-pressed="false"/);
});

test('checkChips: one toggle per value, disabled when told', () => {
    const section = { type: 'checkChips', key: 'fields', options: [{ value: 'name', label: 'Name' }, { value: 'lore', label: 'Lore' }], disabled: s => s.mode === 'semantic' };
    const html = one(section, { fields: ['name'] });
    assert.match(tagOf(html, 'data-value="name"'), /data-fs-action="toggle" data-key="fields".*aria-pressed="true"/);
    assert.match(tagOf(html, 'data-value="lore"'), /aria-pressed="false"/);
    assert.doesNotMatch(tagOf(html, 'data-value="lore"'), / disabled/);
    assert.match(tagOf(one(section, { fields: [], mode: 'semantic' }), 'data-value="lore"'), / disabled/);
});

test('triList: rows show include or exclude, tabs switch with source mode', () => {
    const section = { type: 'triList', rowsKey: 'fandoms', tabs: [{ id: 'a', label: 'Tab A' }, { id: 'b', label: 'Tab B' }], placeholder: 'Find a fandom' };
    const rows = [{ value: 'x', label: 'Xeno', state: 'inc' }, { value: 'y', label: 'Yarn', state: 'exc' }, { value: 'z', label: 'Zed', state: null }];
    const html = one(section, { _ui: { mode: { fandoms: 'b' }, text: { fandoms: 'e' } } }, { fandoms: rows });
    assert.match(tagOf(html, 'data-value="x"', 'fs-tri-row'), /data-fs-action="toggle" data-key="fandoms".*fs-tri-row--inc|fs-tri-row--inc.*data-fs-action="toggle" data-key="fandoms"/);
    assert.match(tagOf(html, 'data-value="y"', 'fs-tri-row'), /fs-tri-row--exc/);
    assert.doesNotMatch(tagOf(html, 'data-value="z"'), /fs-tri-row--/);
    assert.match(text(html), /Tap: include · again: exclude/);
    assert.match(text(html), /\+ Xeno include/);
    assert.match(text(html), /− Yarn exclude/);
    assert.match(tagOf(html, 'data-value="b"'), /data-fs-action="source" data-op="mode" data-key="fandoms".*aria-pressed="true"/);
    assert.match(tagOf(html, '<input'), /data-fs-action="lookup" data-key="fandoms".*value="e"/);
    // no placeholder, no box; no _ui, first tab is on
    const bare = one({ type: 'triList', rowsKey: 'fandoms', tabs: section.tabs }, {}, {});
    assert.doesNotMatch(bare, /<input/);
    assert.match(tagOf(bare, 'data-value="a"'), /aria-pressed="true"/);
});

const tagSection = { type: 'tagPicker', inc: 'tags', exc: 'notTags', groups: 'anyTags' };
const row = (slug, place = null, extra = {}) => ({ slug, label: slug, count: 1200, matched: '', place, ...extra });

test('tagPicker: picked chips are pressed and marked with their place; each chip is known by its tag', () => {
    const html = one(tagSection, {}, { tags: [row('elf', 'or'), row('male', 'inc'), row('dark', 'exc'), row('fae')] });
    const chip = (slug) => tagOf(html, 'fs-tag-chip', `data-tag="${slug}"`);
    assert.deepEqual(['elf', 'male', 'dark', 'fae'].map(t => /aria-pressed="true"/.test(chip(t))), [true, true, true, false]);
    assert.deepEqual(['elf', 'male', 'dark'].map(t => chip(t).match(/data-op="(\w+)"/)[1]), ['ungroup', 'plus', 'minus']);
    assert.match(chip('fae'), /data-twin="tag:fae"/);
    assert.match(chip('dark'), /aria-label="Remove dark"/);
    assert.match(chip('fae'), /aria-label="Must have fae"/);
    assert.match(text(html), /\+ Must have.*or Any of.*− Must not/);
    assert.match(text(html), /Popular tags/);
});

test('tagPicker: short counts, aliases, the pager with more to fetch, and the empty list', () => {
    const html = one(tagSection, {}, { tags: [row('wlw', null, { matched: 'sapphic' }), row('solo', null, { count: null }), row('big', null, { count: 23456 })], tagsMore: 'Load more' });
    assert.match(text(html), /sapphic → wlw 1\.2K/);
    assert.match(text(html), /big 23K/);
    assert.doesNotMatch(text(html), /null/);
    assert.match(tagOf(html, 'aria-label="More"'), /data-fs-action="page" data-key="tags" data-value="1" data-more="tags"/);
    assert.match(text(html), /1–3 of 3\+/);
    assert.doesNotMatch(html, /data-fs-action="more"/);
    const few = one(tagSection, {}, { tags: [row('a'), row('b')] });
    assert.doesNotMatch(few, /fs-pager/, 'no pager when everything fits and the site has no more');
    const none = one(tagSection, {}, { tags: [], tagsMore: '' });
    assert.doesNotMatch(none, /fs-pager/);
    assert.match(text(none), /No tag matches\. Enter adds it as typed\./);
});

test('tagPicker: lookup box attributes and typed text', () => {
    const html = one(tagSection, { _ui: { text: { tags: '-elf' } } }, { tags: [] });
    const input = tagOf(html, '<input');
    assert.match(input, /data-fs-action="lookup" data-key="tags"/);
    assert.match(input, /data-fs-enter="tags"/);
    assert.match(input, /value="-elf"/);
    assert.match(input, /placeholder="Find a tag… \(-tag excludes\)"/);
    assert.match(text(html), /Matching tags/);
});

test('tagPicker: chosen groups and + / − chips', () => {
    const html = one(tagSection, { tags: ['male'], notTags: ['dark'], anyTags: [['elf', 'fae']] });
    assert.match(text(html), /Any of elf or fae/);
    assert.match(tagOf(html, 'data-op="ungroup"', 'data-tag="fae"'), /data-fs-action="tag"/);
    assert.match(tagOf(html, 'data-op="dropGroup"'), /data-fs-action="tag".*data-target-group="0"/);
    assert.match(tagOf(html, 'data-tag="male"'), /data-fs-action="tag" data-op="plus"/);
    assert.match(tagOf(html, 'data-tag="dark"'), /data-fs-action="tag" data-op="minus"/);
    assert.match(text(html), /\+ male/);
    assert.match(text(html), /− dark/);
});

test('tagPicker: the “or” brush says how it works; the others need no words', () => {
    const lookups = { tags: [row('orc')] };
    assert.doesNotMatch(text(one(tagSection, {}, lookups)), /Tap two tags/);
    assert.match(text(one(tagSection, { _ui: { brush: 'or' } }, lookups)), /Tap two tags to make an any-of group; more taps join it\./);
    assert.match(tagOf(one(tagSection, { _ui: { brush: 'or' } }, lookups), 'data-value="or"'), /aria-checked="true"/);
});

const authorSection = { type: 'authorPicker', key: 'authors', modeKey: 'authorMode' };
const authorRows = [{ id: 'chub/ann', name: 'ann', site: 'Chub', count: 2214, on: true }, { id: 'risuai/bo', name: 'bo', site: 'RisuAI', count: 3, on: false }];

test('authorPicker: nothing chosen', () => {
    const html = one(authorSection, {}, { authors: authorRows.map(r => ({ ...r, on: false })) });
    assert.match(text(html), /Author · Any author/);
    assert.match(text(html), /No author filter set/);
    assert.match(tagOf(html, 'data-value="any"'), /data-fs-action="author" data-op="mode".*aria-checked="true"/);
    assert.match(text(html), /By any of.*Not by any of/);
    const input = tagOf(html, '<input');
    assert.match(input, /data-fs-action="lookup" data-key="authors"/);
    assert.match(input, /placeholder="Add an author…"/);
    assert.match(tagOf(html, 'data-id="risuai/bo"'), /data-fs-action="author" data-op="toggle"/);
    assert.match(text(html), /bo RisuAI 3/);
});

test('authorPicker: chips, summary and placeholders per mode', () => {
    const any = one(authorSection, { authors: ['chub/ann'], _ui: { text: { authors: 'an' } } }, { authors: authorRows });
    assert.match(text(any), /Author · By 1 author(?!s)/);
    assert.match(tagOf(any, '<input'), /value="an".*placeholder="Add another author…"/);
    assert.match(tagOf(any, 'data-id="chub/ann"', 'role="checkbox"'), /aria-checked="true"/);
    assert.equal(tags(any, 'data-id="chub/ann"', 'data-op="toggle"').length, 2); // chip ✕ and row
    assert.doesNotMatch(any, /fs-chip--strike/);
    const ex = one(authorSection, { authors: ['chub/ann', 'chub/gone'], authorMode: 'exclude' }, { authors: authorRows });
    assert.match(text(ex), /Author · Not by 2 authors/);
    assert.match(tagOf(ex, '<input'), /placeholder="Leave out another author…"/);
    assert.equal(tags(ex, 'fs-chip--strike').length, 2);
    assert.match(text(ex), /gone chub/); // not in the rows: falls back to the id
    assert.match(tagOf(one(authorSection, { authorMode: 'exclude' }), '<input'), /placeholder="Author to leave out…"/);
});

test('authorPicker: says so at 20 authors', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `chub/a${i}`);
    assert.match(text(one(authorSection, { authors: ids })), /At most 20 authors\./);
    assert.doesNotMatch(text(one(authorSection, { authors: ids.slice(1) })), /At most 20 authors\./);
});

const sources = {
    type: 'includeExclude', key: 'source', notKey: 'notSource',
    options: [{ value: 'chub', label: 'Chub' }, { value: 'risuai', label: 'RisuAI' }, { value: 'wyvern', label: 'Wyvern' }],
    extra: [{ key: 'chubVerified', label: 'Chub verified', enabled: s => s.source?.length === 1 && s.source[0] === 'chub' }],
};

test('includeExclude: include mode by default, with counts on the tabs', () => {
    const html = one(sources, { source: ['chub', 'wyvern'], notSource: ['risuai'] });
    assert.match(text(html), /Include \(2\).*Exclude \(1\)/);
    assert.match(tagOf(html, 'data-value="in"'), /data-fs-action="source" data-op="mode" data-key="source".*aria-checked="true"/);
    assert.match(tagOf(html, 'data-value="chub"'), /data-fs-action="source" data-op="toggle" data-key="source"/);
    assert.match(tagOf(html, 'data-value="chub"'), /aria-checked="true"/);
    const other = tagOf(html, 'data-value="risuai"');
    assert.match(other, /aria-checked="false"/);
    assert.match(other, /fs-check--other/);
    assert.doesNotMatch(tagOf(html, 'data-value="chub"'), /fs-check--other/);
    assert.match(text(html), /Include: cards on any of the chosen sites\. Exclude: cards on none of them\./);
    assert.match(text(one(sources, {})), /Include Exclude/);
});

test('includeExclude: mode out marks only excluded values as checked', () => {
    const html = one(sources, { source: ['chub'], notSource: ['risuai'], _ui: { mode: { source: 'out' } } });
    assert.match(tagOf(html, 'data-value="risuai"'), /aria-checked="true"/);
    assert.match(tagOf(html, 'data-value="chub"'), /aria-checked="false"/);
    assert.match(tagOf(html, 'data-value="chub"'), /fs-check--other/);
    assert.match(tagOf(html, 'data-value="wyvern"'), /aria-checked="false"/);
    assert.equal(tags(html, 'data-op="toggle"', 'aria-checked="true"').length, 1);
});

test('includeExclude: extra checkboxes are disabled until enabled', () => {
    const off = tagOf(one(sources, { source: ['chub', 'risuai'], chubVerified: true }), 'data-key="chubVerified"');
    assert.match(off, /data-fs-action="toggle"/);
    assert.match(off, /aria-disabled="true"/);
    assert.match(off, /fs-check--disabled/);
    assert.match(off, /aria-checked="false"/);
    const on = tagOf(one(sources, { source: ['chub'], chubVerified: true }), 'data-key="chubVerified"');
    assert.doesNotMatch(on, /aria-disabled|fs-check--disabled/);
    assert.match(on, /aria-checked="true"/);
});

const dates = { type: 'dateRange', key: 'added', label: 'Added to cardex', presets: [{ value: 'any', label: 'Any date' }, { value: 'custom', label: 'Custom range…' }] };

test('dateRange: preset select, and two date inputs only for custom', () => {
    const any = one(dates, { added: { preset: 'any', from: '', to: '' } });
    assert.match(tagOf(any, '<select'), /data-fs-action="date" data-key="added" data-part="preset"/);
    assert.doesNotMatch(any, /type="date"/);
    const custom = one(dates, { added: { preset: 'custom', from: '2026-01-02', to: '' } });
    assert.equal(tags(custom, '<input', 'type="date"').length, 2);
    assert.match(tagOf(custom, 'data-part="from"'), /data-fs-action="date" data-key="added".*value="2026-01-02"/);
    assert.match(tagOf(custom, 'data-part="to"'), /value=""/);
});

test('group: title, note and nested sections', () => {
    const html = one({ type: 'group', title: 'Character Library', note: 'stay as you leave them', sections: [{ type: 'switches', items: [{ key: 'hideOwned', label: 'Hide owned' }] }] });
    assert.match(text(html), /Character Library · stay as you leave them.*Hide owned/);
    assert.equal(tags(html, 'data-key="hideOwned"').length, 1);
});

test('saved: rows with run and ⋯ buttons, and save', () => {
    const html = one({ type: 'saved' }, {}, { saved: [{ name: 'dark romance', summary: '+dark', active: true }] });
    assert.match(text(html), /Saved searches.*dark romance \+dark/);
    assert.match(tagOf(html, 'data-fs-action="savedMenu"'), /data-name="dark romance"/);
    assert.match(tagOf(html, 'data-fs-action="savedRun"'), /data-name="dark romance".*aria-pressed="true"/);
    assert.match(tagOf(html, 'data-fs-action="savedNew"'), /<button/);
    assert.match(text(one({ type: 'saved' })), /Save this search…/);
});

test('every label and value is escaped', () => {
    const bad = '<i>"x"</i>';
    const o = [{ value: bad, label: bad }];
    const html = renderSections([
        { type: 'search', key: 'q', placeholder: bad },
        { type: 'segmented', key: 'q', options: o, help: () => bad },
        { type: 'select', key: 'q', label: bad, options: o, help: () => bad, note: () => bad },
        { type: 'switches', items: [{ key: bad, label: bad, hint: bad }] },
        { type: 'chipToggles', items: [{ key: bad, label: bad }] },
        { type: 'checkChips', key: 'q', options: o },
        { type: 'triList', rowsKey: 'r', tabs: [{ id: bad, label: bad }], placeholder: bad },
        { type: 'tagPicker', inc: 'inc', exc: 'exc', groups: 'groups' },
        { type: 'authorPicker', key: 'authors', modeKey: 'm' },
        { type: 'includeExclude', key: 'i', notKey: 'n', options: o, extra: [{ key: bad, label: bad, enabled: () => true }] },
        { type: 'dateRange', key: 'd', label: bad, presets: o },
        { type: 'group', title: bad, note: bad, sections: [] },
        { type: 'saved' },
    ], {
        q: bad, inc: [bad], exc: [bad], groups: [[bad, bad]], authors: [`${bad}/${bad}`], d: { preset: 'custom', from: bad, to: bad },
        _ui: { orOpen: bad, text: { tags: bad, authors: bad, r: bad } },
    }, {
        r: [{ value: bad, label: bad, state: 'inc' }],
        tags: [{ slug: bad, label: bad, count: 1, matched: bad, place: null }],
        tagTargets: () => [{ label: bad, target: { tag: bad } }],
        tagsMore: bad,
        authors: [{ id: bad, name: bad, site: bad, count: 1, on: false }],
        saved: [{ name: bad, summary: bad }],
    });
    assert.doesNotMatch(html, /<i>|"x"/);
    assert.match(html, /&lt;i&gt;&quot;x&quot;/);
});

test('numbers: one number box per item, set by key, empty for null, in one row', () => {
    const section = { type: 'numbers', items: [
        { key: 'minTokens', label: 'Min tokens', placeholder: '300' },
        { key: 'maxTokens', label: 'Max tokens', placeholder: 'any' },
    ] };
    const html = one(section, { minTokens: 0, maxTokens: null });
    assert.match(html, /class="fs-number-row"/);
    const min = tagOf(html, 'data-key="minTokens"');
    assert.match(min, /^<input type="number" inputmode="numeric" min="0"/);
    assert.match(min, /data-fs-action="set"/);
    assert.match(min, /data-fs-number="1"/);
    assert.match(min, /value="0"/);
    assert.match(min, /placeholder="300"/);
    const max = tagOf(html, 'data-key="maxTokens"');
    assert.match(max, /value=""/);
    assert.match(max, /placeholder="any"/);
    assert.match(text(html), /Min tokens.*Max tokens/);
    // dotted keys and escaping, as elsewhere
    const bad = '<i>"x"';
    const odd = one({ type: 'numbers', items: [{ key: 'must.n', label: bad, placeholder: bad }] }, { must: { n: 12 } });
    assert.match(tagOf(odd, 'data-key="must.n"'), /value="12"/);
    assert.doesNotMatch(odd, /<i>|"x"/);
});

test('an unknown section type is an error', () => {
    assert.throws(() => one({ type: 'nope' }), /nope/);
});

test('dotted keys read by path, and data-key keeps the dots', () => {
    const state = { must: { music: true, q: 'deep', sort: 'b', fields: ['name'], mode: 'x', inc: ['chub'], exc: ['risuai'], when: { preset: 'custom', from: '2026-01-02', to: '' }, who: ['chub/ann'], whoMode: 'exclude', tags: ['elf'] } };
    const o = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];
    const sw = one({ type: 'switches', items: [{ key: 'must.music', label: 'Music' }] }, state);
    assert.match(tagOf(sw, 'data-key="must.music"'), /aria-checked="true"/);
    assert.match(tagOf(one({ type: 'chipToggles', items: [{ key: 'must.music', label: 'Music' }] }, state), 'data-key="must.music"'), /aria-pressed="true"/);
    assert.match(tagOf(one({ type: 'search', key: 'must.q', placeholder: '' }, state), '<input'), /data-key="must.q" value="deep"/);
    assert.match(tagOf(one({ type: 'segmented', key: 'must.sort', options: o }, state), 'data-value="b"'), /aria-pressed="true"/);
    assert.match(tagOf(one({ type: 'select', key: 'must.sort', label: 'S', options: o }, state), 'value="b"'), / selected/);
    assert.match(tagOf(one({ type: 'checkChips', key: 'must.fields', options: [{ value: 'name', label: 'Name' }] }, state), 'data-value="name"'), /aria-pressed="true"/);
    const inc = one({ ...sources, key: 'must.inc', notKey: 'must.exc', extra: [{ key: 'must.music', label: 'M', enabled: () => true }] }, state);
    assert.match(tagOf(inc, 'data-value="chub"'), /aria-checked="true"/);
    assert.match(tagOf(inc, 'data-value="risuai"'), /fs-check--other/);
    assert.match(tagOf(inc, 'data-key="must.music"'), /aria-checked="true"/);
    assert.match(tagOf(one({ ...dates, key: 'must.when' }, state), 'data-part="from"'), /value="2026-01-02"/);
    const author = one({ type: 'authorPicker', key: 'must.who', modeKey: 'must.whoMode' }, state);
    assert.match(text(author), /Not by 1 author/);
    assert.match(text(one({ type: 'tagPicker', inc: 'must.tags', exc: 'must.none', groups: 'must.none' }, state)), /\+ elf/);
    // a missing branch is just empty
    assert.match(tagOf(one({ type: 'switches', items: [{ key: 'no.such', label: 'N' }] }), 'data-key="no.such"'), /aria-checked="false"/);
});

test('select: shown() overrides which value is selected', () => {
    const section = { type: 'select', key: 'sort', label: 'Sort by', options: [{ value: 'name', label: 'Name' }, { value: 'relevance', label: 'Relevance' }], shown: s => s.mode === 'semantic' ? 'relevance' : s.sort };
    const html = one(section, { sort: 'name', mode: 'semantic' });
    assert.match(tagOf(html, 'value="relevance"'), / selected/);
    assert.doesNotMatch(tagOf(html, 'value="name"'), / selected/);
    assert.match(tagOf(one(section, { sort: 'name' }), 'value="name"'), / selected/);
});

test('includeExclude: collapsible shows its body only when open', () => {
    const section = { ...sources, collapsible: true };
    const shut = one(section, {});
    assert.match(tagOf(shut, 'data-fs-action="uiToggle"'), /data-key="source".*aria-expanded="false"/);
    assert.match(text(shut), /All sources/);
    assert.doesNotMatch(shut, /data-fs-action="source"|Include: cards/);
    const open = one(section, { source: ['chub', 'wyvern'], notSource: ['risuai'], _ui: { open: { source: true } } });
    assert.match(tagOf(open, 'data-fs-action="uiToggle"'), /aria-expanded="true"/);
    assert.match(text(open), /Sources · 2 included, 1 excluded/);
    assert.equal(tags(open, 'data-op="toggle"').length, 3);
    assert.match(text(one(section, { notSource: ['risuai'] })), /Sources · 1 excluded/);
    assert.match(text(one(section, { source: ['chub'] })), /Sources · 1 included(?!,)/);
    // not collapsible: no header button, body always there
    assert.doesNotMatch(one(sources, {}), /uiToggle/);
});

test('triList: chips come from the chosen list, even for items not among the rows', () => {
    const section = { type: 'triList', rowsKey: 'saucepanTags' };
    const chosen = [
        { key: 'fandoms', value: 'hk', label: 'Hollow Knight', state: 'inc' },
        { key: 'tags', value: 'gore', label: 'gore', state: 'exc' },
    ];
    const html = one(section, {}, { saucepanTags: [{ value: 'x', label: 'Xeno', state: 'inc' }], chosen: { saucepanTags: chosen } });
    assert.match(tagOf(html, 'data-value="hk"'), /fs-chip--include.*data-fs-action="toggle" data-key="fandoms"/);
    assert.match(tagOf(html, 'data-value="gore"'), /fs-chip--exclude.*data-fs-action="toggle" data-key="tags"/);
    assert.match(text(html), /\+ Hollow Knight.*− gore/);
    // the rows are only what was listed, and a chosen row makes no chip by itself
    assert.equal(tags(html, 'fs-tri-row').length, 1);
    assert.equal(tags(html, 'fs-chip ').length, 2);
    // with no rows at all the chips stay
    assert.match(text(one(section, {}, { saucepanTags: [], chosen: { saucepanTags: chosen } })), /\+ Hollow Knight/);
});

test('triList: chosen chips are escaped', () => {
    const bad = '<i>"x"</i>';
    const html = one({ type: 'triList', rowsKey: 'r' }, {}, { chosen: { r: [{ key: bad, value: bad, label: bad, state: 'inc' }] } });
    assert.doesNotMatch(html, /<i>|"x"/);
    assert.match(html, /data-key="&lt;i&gt;/);
});

test('tagPicker: chosen chips use lookups.tagLabel when given, the slug otherwise', () => {
    const state = { tags: ['male'], notTags: ['dark'], anyTags: [['elf', 'fae']] };
    const plain = one(tagSection, state, { tags: [] });
    // no tagLabel: exactly as before (cardex)
    assert.equal(one(tagSection, state, { tags: [], tagLabel: undefined }), plain);
    const names = { male: '♂ Male', elf: 'Elf <3', dark: 'Dark' };
    const html = one(tagSection, state, { tags: [], tagLabel: (slug) => names[slug] });
    assert.match(text(html), /Any of Elf &lt;3 or fae/); // escaped; fae has no name, so its slug
    assert.match(text(html), /\+ ♂ Male/);
    assert.match(text(html), /− Dark/);
    // the actions still carry slugs
    assert.match(tagOf(html, 'data-op="ungroup"', 'data-tag="elf"'), /aria-label="Take Elf &lt;3 out of this group"/);
    assert.match(tagOf(html, 'data-op="plus"', 'data-tag="male"'), /aria-label="Remove \+ ♂ Male"/);
    assert.match(tagOf(html, 'data-op="minus"', 'data-tag="dark"'), /aria-label="Remove − Dark"/);
});

test('tagPicker: the empty-box heading comes from emptyTitle, "Popular tags" by default', () => {
    assert.match(text(one(tagSection, {}, { tags: [] })), /Popular tags/);
    const all = { ...tagSection, emptyTitle: 'All tags' };
    assert.match(text(one(all, {}, { tags: [] })), /All tags/);
    assert.doesNotMatch(text(one(all, {}, { tags: [] })), /Popular tags/);
    assert.match(text(one(all, { _ui: { text: { tags: 'elf' } } }, { tags: [] })), /Matching tags/);
});

test('numbers: a help line under the boxes when the section has one', () => {
    const html = one({ type: 'numbers', items: [{ key: 'n', label: 'N' }], help: (s) => s.n ? `n is ${s.n}` : null }, { n: 3 });
    assert.match(text(html), /n is 3/);
    assert.doesNotMatch(one({ type: 'numbers', items: [{ key: 'n', label: 'N' }], help: () => null }, {}), /fs-help/);
});
