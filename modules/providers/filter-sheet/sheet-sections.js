// Section markup for the shared filter sheet. Pure (node-testable): state and lookups in, HTML out.
// The sheet controller turns each control's data-fs-* attributes into an action.
// A state key may be a dotted path ('must.playbooks').
// state._ui holds what is on screen only (never saved): brush, orPending, orFresh, open[key], mode[key], text[key], page[key].

import { esc } from './sheet-model.js';

const MAX_AUTHORS = 20;
const SOURCES_HELP = 'The sites a card is listed on. Include: cards on any of the chosen sites. Exclude: cards on none of them.';
const SOURCES_NOTE = 'Chub’s verified and recommended marks work when Chub is the only site included.';
const XMARK = '<i class="fa-solid fa-xmark"></i>';

const getPath = (state, key) => String(key).split('.').reduce((at, part) => at?.[part], state);
const uiText = (state, key) => state._ui?.text?.[key] ?? '';
const uiMode = (state, key, fallback) => state._ui?.mode?.[key] ?? fallback;
const count = (n) => n == null ? '' : Number(n).toLocaleString('en-US');

/** ` data-foo="…"` pairs; `fsAction` becomes data-fs-action. */
const data = (attrs) => Object.entries(attrs)
    .map(([k, v]) => ` data-${k.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}="${esc(v)}"`).join('');

const button = (cls, attrs, inner, extra = '') =>
    `<button type="button" class="${cls}"${data(attrs)}${extra}>${inner}</button>`;

const line = (cls, value) => value ? `<div class="${cls}">${esc(value)}</div>` : '';
const section = (type, inner) => `<div class="fs-section fs-section--${type}">${inner}</div>`;

/** A checkbox or include/exclude mark beside its label. */
const check = (cls, attrs, { checked, mark = '✓', label, tail = '' }, extra = '') => button(cls, attrs,
    `<span class="fs-check-mark" aria-hidden="true">${checked ? mark : ''}</span><span class="fs-check-label">${esc(label)}</span>${tail}`,
    ` role="checkbox" aria-checked="${checked}"${extra}`);

const lookupBox = (state, key, placeholder, extra = {}) =>
    `<label class="fs-sr-only" for="fs-lookup-${esc(key)}">${esc(placeholder)}</label>`
    + `<input type="text" id="fs-lookup-${esc(key)}" class="fs-input"${data({ fsAction: 'lookup', key, ...extra })}`
    + ` value="${esc(uiText(state, key))}" placeholder="${esc(placeholder)}" autocomplete="off">`;

const removable = (cls, label, removeLabel, attrs) =>
    `<span class="${cls}">${label}${button('fs-chip-x', attrs, XMARK, ` aria-label="${esc(removeLabel)}"`)}</span>`;

function search({ key, placeholder }, state) {
    const value = getPath(state, key) ?? '';
    return section('search',
        `<label class="fs-label" for="fs-search-${esc(key)}">Search</label><div class="fs-search-box">`
        + `<input type="text" id="fs-search-${esc(key)}" class="fs-input"${data({ fsAction: 'set', key })} value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" enterkeyhint="search" data-fs-submit="1">`
        + (value ? button('fs-search-clear', { fsAction: 'set', key, value: '' }, XMARK, ' aria-label="Clear search"') : '')
        + '</div>');
}

function segmented({ key, options, help }, state) {
    return section('segmented', '<div class="fs-segmented">' + options.map(o =>
        button('fs-segment', { fsAction: 'set', key, value: o.value }, esc(o.label), ` aria-pressed="${String(getPath(state, key)) === String(o.value)}"`),
    ).join('') + '</div>' + line('fs-help', help?.(state)));
}

const selectBox = (label, attrs, options, value, disabled) =>
    `<label class="fs-field"><span class="fs-label">${esc(label)}</span>`
    + `<select class="fs-select"${data(attrs)}${disabled ? ' disabled' : ''}>`
    + options.map(o => `<option value="${esc(o.value)}"${String(o.value) === String(value) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
    + '</select></label>';

function select({ key, label, options, help, disabled, note, shown }, state) {
    return section('select', selectBox(label, { fsAction: 'set', key }, options, shown ? shown(state) : getPath(state, key), disabled?.(state))
        + line('fs-help', help?.(state)) + line('fs-note', note?.(state)));
}

function switches({ items }, state) {
    return section('switches', items.map(({ key, label, hint }) =>
        `<button type="button" class="fs-switch" role="switch" aria-checked="${!!getPath(state, key)}"${data({ fsAction: 'toggle', key })}>`
        + `<span class="fs-switch-text"><span class="fs-switch-label">${esc(label)}</span>`
        + (hint ? ` <span class="fs-switch-hint">${esc(hint)}</span>` : '')
        + '</span><span class="fs-switch-track" aria-hidden="true"><span class="fs-switch-knob"></span></span></button>',
    ).join(''));
}

/** Number boxes side by side; an empty box stands for null (data-fs-number makes parseAction read a number). */
function numbers({ items, help }, state) {
    return section('numbers', '<div class="fs-number-row">' + items.map(({ key, label, placeholder = '' }) => {
        const value = getPath(state, key);
        return `<label class="fs-field"><span class="fs-label">${esc(label)}</span>`
            + `<input type="number" inputmode="numeric" min="0" class="fs-input"${data({ fsAction: 'set', key, fsNumber: '1' })}`
            + ` value="${esc(value ?? '')}" placeholder="${esc(placeholder)}"></label>`;
    }).join('') + '</div>' + line('fs-help', help?.(state)));
}

const toggleChip = (attrs, label, pressed, disabled) =>
    button('fs-toggle-chip', attrs, esc(label), ` aria-pressed="${pressed}"${disabled ? ' disabled' : ''}`);

function chipToggles({ items }, state) {
    return section('chipToggles', '<div class="fs-chips">' + items.map(({ key, label }) =>
        toggleChip({ fsAction: 'toggle', key }, label, !!getPath(state, key))).join('') + '</div>');
}

function checkChips({ key, options, disabled }, state) {
    const chosen = getPath(state, key) || [];
    const off = !!disabled?.(state);
    return section('checkChips', '<div class="fs-chips">' + options.map(o =>
        toggleChip({ fsAction: 'toggle', key, value: o.value }, o.label, chosen.includes(o.value), off)).join('') + '</div>');
}

const TRI = { inc: { mark: '+', word: 'include' }, exc: { mark: '−', word: 'exclude' } };

function triList({ tabs, rowsKey, placeholder }, state, lookups) {
    const rows = lookups[rowsKey] || [];
    const active = uiMode(state, rowsKey, tabs?.[0]?.id);
    const attrs = (value, key = rowsKey) => ({ fsAction: 'toggle', key, value });
    // Chips have their own list: a choice stays on screen whatever tab or search the rows show.
    const chosen = (lookups.chosen?.[rowsKey] || []).filter(c => TRI[c.state]);
    return section('triList',
        '<div class="fs-hint">Tap: include · again: exclude</div>'
        + (chosen.length ? '<div class="fs-chips">' + chosen.map(c => button(
            `fs-chip fs-chip--${c.state === 'inc' ? 'include' : 'exclude'}`, attrs(c.value, c.key), `${TRI[c.state].mark} ${esc(c.label)}`)).join('') + '</div>' : '')
        + (tabs?.length ? '<div class="fs-segmented">' + tabs.map(t => button('fs-segment',
            { fsAction: 'source', op: 'mode', key: rowsKey, value: t.id }, esc(t.label), ` aria-pressed="${t.id === active}"`)).join('') + '</div>' : '')
        + (placeholder ? lookupBox(state, rowsKey, placeholder) : '')
        + '<div class="fs-rows">' + rows.map(r => {
            const tri = TRI[r.state];
            return button(`fs-tri-row${tri ? ` fs-tri-row--${r.state}` : ''}`, attrs(r.value),
                `<span class="fs-tri-mark" aria-hidden="true">${tri?.mark ?? ''}</span> <span class="fs-tri-label">${esc(r.label)}</span>`
                + ` <span class="fs-tri-state">${tri?.word ?? ''}</span>`);
        }).join('') + '</div>');
}

/** The chosen tags' chips; `name` gives a tag's display name (lookups.tagLabel), the slug when it has none. */
function tagChosen({ inc, exc, groups }, state, name) {
    const groupChips = (getPath(state, groups) || []).map((members, i) =>
        '<span class="fs-chip fs-chip--include fs-chip--group"><span class="fs-group-lead">Any of</span> '
        + members.map((tag, n) => (n ? ' <span class="fs-group-or">or</span> ' : '')
            + removable('fs-group-member', esc(name(tag)), `Take ${name(tag)} out of this group`, { fsAction: 'tag', op: 'ungroup', tag })).join('')
        + button('fs-chip-x fs-group-drop', { fsAction: 'tag', op: 'dropGroup', targetGroup: i }, XMARK, ' aria-label="Remove this group"')
        + '</span>');
    const single = (tag, op, mark, tone) =>
        removable(`fs-chip fs-chip--${tone}`, `${mark} ${esc(name(tag))}`, `Remove ${mark} ${name(tag)}`, { fsAction: 'tag', op, tag });
    const all = [
        ...groupChips,
        ...(getPath(state, inc) || []).map(t => single(t, 'plus', '+', 'include')),
        ...(getPath(state, exc) || []).map(t => single(t, 'minus', '−', 'exclude')),
    ];
    return all.length ? `<div class="fs-chips">${all.join('')}</div>` : '';
}

// Lists stay short on a phone: this many on screen, with ‹ › for the rest.
export const PER_PAGE = { tags: 16, authors: 5 };

const short = (n) => {
    if (n == null) return '';
    const cut = (x) => x.toFixed(1).replace(/\.0$/, '');
    return n >= 1e6 ? `${cut(n / 1e6)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${cut(n / 1e3)}K` : String(n);
};

/** The page of `rows` to show. A page past what is loaded shows the last loaded one. */
function pageOf(state, key, rows) {
    const per = PER_PAGE[key];
    const want = Math.max(0, state._ui?.page?.[key] ?? 0);
    const page = Math.min(want, Math.max(0, Math.ceil(rows.length / per) - 1));
    return { want, page, from: page * per, items: rows.slice(page * per, page * per + per), per };
}

/** ‹ 17–32 of 900 ›. The steps are relative to the page asked for, so ‹ always lands one before the page shown. */
function pager(key, { want, page, from, items, per }, rows, { more, total } = {}) {
    if (rows.length <= per && !more) return '';
    const atEnd = from + items.length >= rows.length;
    const arrow = (dir, icon, label, disabled, extra = {}) => button('fs-page', { fsAction: 'page', key, value: (dir < 0 ? page - 1 : page + 1) - want, ...extra, twin: `page:${key}:${dir < 0 ? 'prev' : 'next'}` },
        `<i class="fa-solid ${icon}" aria-hidden="true"></i>`, ` aria-label="${label}"${disabled ? ' disabled' : ''}`);
    const of = total ?? rows.length;
    return '<div class="fs-pager">'
        + arrow(-1, 'fa-chevron-left', 'Previous', page === 0)
        + `<span class="fs-page-range">${items.length ? `${count(from + 1)}–${count(from + items.length)}` : '0'} of ${count(of)}${more && total == null ? '+' : ''}</span>`
        + arrow(1, 'fa-chevron-right', 'More', atEnd && !more, atEnd && more ? { more: key } : {})
        + '</div>';
}

const BRUSHES = [['plus', '+ Must have'], ['or', 'or Any of'], ['minus', '− Must not']];

/** What a tap on an unpicked tag does; a source without any-of groups has no “or”. */
const brushOf = (state, spec) => {
    const b = state._ui?.brush ?? 'plus';
    return b === 'or' && !spec.groups ? 'plus' : b;
};

function brushes(spec, state) {
    const now = brushOf(state, spec);
    return '<div class="fs-segmented fs-brush" role="radiogroup" aria-label="What a tap does">'
        + BRUSHES.filter(([v]) => v !== 'or' || spec.groups)
            .map(([value, label]) => button('fs-segment', { fsAction: 'brush', value }, esc(label), ` role="radio" aria-checked="${now === value}"`)).join('')
        + '</div>';
}

/**
 * A tag's chip. Picked, a tap takes it out again. Unpicked, the brush decides: with “or”, the first
 * tap makes it a must-have that waits for a partner, the next tap groups the two, and later taps join
 * that group, until “or” is picked again.
 */
function tagChip(r, state, spec) {
    const { slug, label, place } = r;
    let act;
    if (place === 'inc') act = { op: 'plus' };
    else if (place === 'exc') act = { op: 'minus' };
    else if (place === 'or') act = { op: 'ungroup' };
    else {
        const brush = brushOf(state, spec);
        const ui = state._ui || {};
        const groups = spec.groups ? getPath(state, spec.groups) || [] : [];
        const pending = ui.orPending && (getPath(state, spec.inc) || []).includes(ui.orPending) ? ui.orPending : null;
        if (brush === 'minus') act = { op: 'minus' };
        else if (brush !== 'or') act = { op: 'plus' };
        else if (!ui.orFresh && pending && pending !== slug) act = { op: 'orWith', targetTag: pending };
        else if (!ui.orFresh && !pending && groups.length) act = { op: 'orWith', targetGroup: groups.length - 1 };
        else act = { op: 'plus', orPend: '' };
    }
    const mark = { inc: '+', exc: '−', or: 'or' }[place];
    const verb = place ? 'Remove' : { plus: 'Must have', minus: 'Must not have', orWith: 'Any of, with' }[act.op] || 'Must have';
    return button(`fs-tag-chip${place ? ` fs-tag-chip--${place}` : ''}`, { fsAction: 'tag', tag: slug, ...act, twin: `tag:${slug}` },
        (mark ? `<span class="fs-chip-mark" aria-hidden="true">${mark}</span> ` : '')
        + `<span class="fs-chip-name">${r.matched ? `${esc(r.matched)} → ` : ''}${esc(label)}</span>`
        + (r.count != null ? ` <span class="fs-count">${short(r.count)}</span>` : ''),
        ` aria-pressed="${!!place}" aria-label="${esc(`${verb} ${label}`)}"`);
}

function tagPicker(spec, state, lookups) {
    const rows = lookups.tags || [];
    const typed = uiText(state, 'tags').trim().replace(/^-/, '');
    const name = (tag) => lookups.tagLabel?.(tag) || tag;
    const shown = pageOf(state, 'tags', rows);
    const hint = spec.groups && brushOf(state, spec) === 'or' ? 'Tap two tags to make an any-of group; more taps join it.' : '';
    return section('tagPicker',
        `<div class="fs-title">Tags</div>`
        + tagChosen(spec, state, name)
        + brushes(spec, state)
        + line('fs-help', hint)
        + lookupBox(state, 'tags', spec.findLabel || 'Find a tag… (-tag excludes)', { fsEnter: 'tags' })
        + `<div class="fs-rows-title">${typed ? 'Matching tags' : esc(spec.emptyTitle || 'Popular tags')}</div>`
        + `<div class="fs-chip-grid">${shown.items.map(r => tagChip(r, state, spec)).join('')}</div>`
        + (rows.length ? '' : `<div class="fs-empty">${esc(spec.noMatch || 'No tag matches. Enter adds it as typed.')}</div>`)
        + pager('tags', shown, rows, { more: lookups.tagsMore, total: lookups.tagsTotal }));
}

function authorPicker({ key, modeKey }, state, lookups) {
    const chosen = getPath(state, key) || [];
    const rows = lookups.authors || [];
    const shown = pageOf(state, 'authors', rows);
    const exclude = getPath(state, modeKey) === 'exclude';
    const n = chosen.length;
    const summary = n ? `${exclude ? 'Not by' : 'By'} ${n} author${n === 1 ? '' : 's'}` : 'Any author';
    const placeholder = exclude
        ? (n ? 'Leave out another author…' : 'Author to leave out…')
        : (n ? 'Add another author…' : 'Add an author…');
    const chips = chosen.map(id => {
        // A chosen author need not be among the rows on screen; the id is "source/handle".
        const [source, ...handle] = String(id).split('/');
        const a = rows.find(r => r.id === id) || { name: handle.join('/'), site: source };
        return removable(`fs-chip fs-chip--${exclude ? 'exclude fs-chip--strike' : 'include'}`,
            `<span class="fs-chip-name">${esc(a.name)}</span> <span class="fs-badge">${esc(a.site)}</span>`,
            `Remove ${a.name}`, { fsAction: 'author', op: 'toggle', id });
    }).join('');
    const mode = (value, label) => button('fs-segment', { fsAction: 'author', op: 'mode', value }, label,
        ` role="radio" aria-checked="${(value === 'exclude') === exclude}"`);
    return section('authorPicker',
        `<div class="fs-title">Author <span class="fs-title-note">· ${summary}</span></div>`
        + `<div class="fs-segmented" role="radiogroup" aria-label="Author mode">${mode('any', 'By any of')}${mode('exclude', 'Not by any of')}</div>`
        + `<div class="fs-chips">${chips || '<span class="fs-empty">No author filter set</span>'}</div>`
        + lookupBox(state, 'authors', placeholder)
        + '<div class="fs-rows">' + shown.items.map(r => check('fs-check', { fsAction: 'author', op: 'toggle', id: r.id }, {
            checked: !!r.on, mark: exclude ? '−' : '✓', label: r.name,
            tail: ` <span class="fs-badge">${esc(r.site)}</span> <span class="fs-count">${count(r.count)}</span>`,
        })).join('')
        + (rows.length ? '' : '<div class="fs-empty">No author matches.</div>') + '</div>'
        + pager('authors', shown, rows)
        + line('fs-help', uiText(state, 'authors').trim()
            ? 'Matching authors · an author is one account on one site'
            : 'Most cards first · an author is one account on one site · at most 20')
        + (n >= MAX_AUTHORS ? '<div class="fs-note">At most 20 authors.</div>' : ''));
}

function includeExclude({ key, notKey, options, extra, help = SOURCES_HELP, extraNote = SOURCES_NOTE, collapsible }, state) {
    const inc = getPath(state, key) || [];
    const exc = getPath(state, notKey) || [];
    const mode = uiMode(state, key, 'in');
    const [mine, other] = mode === 'out' ? [exc, inc] : [inc, exc];
    const tab = (value, label, n) => button('fs-segment', { fsAction: 'source', op: 'mode', key, value },
        n ? `${label} (${n})` : label, ` role="radio" aria-checked="${mode === value}"`);
    const summary = [inc.length && `${inc.length} included`, exc.length && `${exc.length} excluded`].filter(Boolean).join(', ');
    const extras = (extra || []).map(x => {
        const enabled = !!x.enabled(state);
        return check(`fs-check${enabled ? '' : ' fs-check--disabled'}`, { fsAction: 'toggle', key: x.key },
            { checked: enabled && !!getPath(state, x.key), label: x.label }, enabled ? '' : ' aria-disabled="true"');
    }).join('');
    const heading = summary ? `Sources · ${summary}` : 'All sources';
    const open = !collapsible || !!state._ui?.open?.[key];
    const header = collapsible
        ? button('fs-collapse', { fsAction: 'uiToggle', key }, esc(heading), ` aria-expanded="${open}"`)
        : `<div class="fs-title">${heading}</div>`;
    if (!open) return section('includeExclude', header);
    return section('includeExclude', header
        + line('fs-help', help)
        + '<div class="fs-segmented" role="radiogroup" aria-label="Edit which list">'
        + tab('in', 'Include', inc.length) + tab('out', 'Exclude', exc.length) + '</div>'
        + `<div class="fs-checks fs-checks--${mode === 'out' ? 'out' : 'in'}">` + options.map(o => check(
            `fs-check${other.includes(o.value) ? ' fs-check--other' : ''}`,
            { fsAction: 'source', op: 'toggle', key, value: o.value },
            { checked: mine.includes(o.value), mark: mode === 'out' ? '−' : '✓', label: o.label })).join('') + '</div>'
        + (extras ? `<div class="fs-checks fs-checks--extra">${extras}${line('fs-help', extraNote)}</div>` : ''));
}

function dateRange({ key, label, presets }, state) {
    const { preset = 'any', from = '', to = '' } = getPath(state, key) || {};
    const input = (part, name, value) => `<label class="fs-field"><span class="fs-label">${name}</span>`
        + `<input type="date" class="fs-input"${data({ fsAction: 'date', key, part })} value="${esc(value)}"></label>`;
    return section('dateRange', selectBox(label, { fsAction: 'date', key, part: 'preset' }, presets, preset)
        + (preset === 'custom' ? `<div class="fs-date-pair">${input('from', 'From', from)}${input('to', 'To', to)}</div>` : ''));
}

function group({ title, note, sections }, state, lookups) {
    return `<section class="fs-group"><div class="fs-group-title">${esc(title)}`
        + (note ? ` <span class="fs-title-note">· ${esc(note)}</span>` : '')
        + `</div>${renderSections(sections, state, lookups)}</section>`;
}

function saved(_spec, _state, lookups) {
    return section('saved', '<div class="fs-title">Saved searches</div>'
        + (lookups.saved || []).map(({ name, summary, active }) => '<div class="fs-saved-line">'
            + button('fs-saved-run', { fsAction: 'savedRun', name },
                `<span class="fs-saved-name">${esc(name)}</span> <span class="fs-saved-summary">${esc(summary)}</span>`,
                ` aria-pressed="${!!active}"`)
            + button('fs-saved-menu', { fsAction: 'savedMenu', name }, '<i class="fa-solid fa-ellipsis"></i>',
                ` aria-label="Options for ${esc(name)}"`)
            + '</div>').join('')
        + button('fs-saved-save', { fsAction: 'savedNew' }, 'Save this search…'));
}

const RENDERERS = {
    search, segmented, select, switches, numbers, chipToggles, checkChips, triList,
    tagPicker, authorPicker, includeExclude, dateRange, group, saved,
};

/**
 * @param {Array<{type: string}>} sections in screen order
 * @param {object} state the source's filter state, plus `_ui`
 * @param {object} [lookups] rows that come from outside the state
 * @returns {string} HTML
 */
export function renderSections(sections, state, lookups = {}) {
    return (sections || []).map(s => {
        const render = RENDERERS[s.type];
        if (!render) throw new Error(`Unknown filter sheet section: ${s.type}`);
        return render(s, state, lookups);
    }).join('');
}
