// What every filter-sheet source shares: date choices, the common sheet actions (set, toggle, tags
// with the + / or / − brush, dates, Enter in the tag box) and a small chip builder. Pure.

import { applyTagOp, tagPlace } from './tag-groups.js';

export const DATE_PRESETS = [
    { value: 'any', label: 'Any date' },
    { value: 'day', label: 'Past day' },
    { value: 'week', label: 'Past week' },
    { value: 'month', label: 'Past month' },
    { value: 'year', label: 'Past year' },
    { value: 'custom', label: 'Custom range…' },
];
const PRESET_DAYS = { day: 1, week: 7, month: 30, year: 365 };
export const ANY_DATE = Object.freeze({ preset: 'any', from: '', to: '' });

/** A real calendar date with a four-digit year ('0002-01-15' is a year still being typed). */
export function realDate(text) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(String(text))) return false;
    const d = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function normalizeDate(raw) {
    const preset = DATE_PRESETS.some(p => p.value === raw?.preset) ? raw.preset : 'any';
    const text = (v) => (typeof v === 'string' ? v : '');
    return preset === 'custom' ? { preset, from: text(raw.from), to: text(raw.to) } : { preset, from: '', to: '' };
}

/** The days a date choice stands for, as YYYY-MM-DD, each only when usable. */
export function dateBounds({ preset, from, to } = ANY_DATE, today = new Date()) {
    if (preset === 'custom') return { after: realDate(from) ? from : null, before: realDate(to) ? to : null };
    const days = PRESET_DAYS[preset];
    return { after: days ? new Date(today.getTime() - days * 86400000).toISOString().slice(0, 10) : null, before: null };
}

/** "Created past week", "Created 2026-01-01 – 2026-02-01"; null when the choice filters nothing. */
export function dateText(verb, { preset, from, to } = ANY_DATE) {
    if (preset !== 'custom') return PRESET_DAYS[preset] ? `${verb} past ${preset}` : null;
    const [a, b] = [realDate(from) ? from : null, realDate(to) ? to : null];
    if (a && b) return `${verb} ${a} – ${b}`;
    if (a) return `${verb} from ${a}`;
    return b ? `${verb} until ${b}` : null;
}

/** A whole number at or above zero, else null (an emptied box). */
export function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Tag keys as strings, each once, at most `max`. */
export function cleanTags(list, max = 20) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const t of list) {
        const s = t == null ? '' : String(t);
        if (s && !out.includes(s)) out.push(s);
        if (out.length >= max) break;
    }
    return out;
}

const getPath = (state, path) => path.reduce((at, part) => at?.[part], state);
export function setPath(state, [head, ...rest], value) {
    return { ...state, [head]: rest.length ? setPath(state[head] ?? {}, rest, value) : value };
}
const toggled = (list, value) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];

/**
 * The actions most sheets share. Unknown types give undefined, so a source can try its own after.
 * @param {{ tagKeys: { inc: string, exc: string, groups?: string }, maxTags?: number,
 *   tagFromText?: (text: string) => string | null }} opts  tagFromText turns typed text into a tag key
 */
export function reduceCommon(state, action, { tagKeys, maxTags = 20, tagFromText } = {}) {
    const { type, key, value } = action;
    switch (type) {
        case 'set':
            return setPath(state, key.split('.'), value);
        case 'toggle': {
            const path = key.split('.');
            const current = getPath(state, path);
            return setPath(state, path, value !== undefined && Array.isArray(current) ? toggled(current, value) : !current);
        }
        case 'tag':
            return tagKeys ? applyTagOp(state, tagKeys, action, { max: maxTags }).state : state;
        case 'date': {
            const next = { ...(state[key] || ANY_DATE), [action.part]: value };
            if (action.part === 'preset' && value !== 'custom') Object.assign(next, { from: '', to: '' });
            return { ...state, [key]: next };
        }
        case 'enter': {
            if (key !== 'tags' || !tagKeys || !tagFromText) return state;
            let next = state;
            let typed = false;
            for (const part of String(value ?? '').split(',').map(p => p.trim()).filter(Boolean)) {
                const minus = part.startsWith('-');
                const tag = tagFromText(minus ? part.slice(1).trim() : part);
                if (!tag) continue;
                typed = true;
                // Enter only adds; + or − on a tag already there would take it off
                if (tagPlace(next, tagKeys, tag) === (minus ? 'exc' : 'inc')) continue;
                next = applyTagOp(next, tagKeys, { op: minus ? 'minus' : 'plus', tag }, { max: maxTags }).state;
            }
            return typed ? setPath(next, ['_ui', 'text', 'tags'], '') : state;
        }
        default:
            return undefined;
    }
}

/** A chip list to fill: add(id, label, patch, tone) and off(key, label) for a true switch. */
export function chipList(state) {
    const chips = [];
    const add = (id, label, patch, tone = 'neutral') => chips.push({ id, label, tone, patch });
    const off = (key, label) => { if (state[key]) add(key, label, { [key]: false }); };
    return { chips, add, off };
}
