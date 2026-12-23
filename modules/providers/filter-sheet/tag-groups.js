// The + / or / − tag rules shared by cardex and Saucepan. Pure: nothing here mutates its input.
// A tag sits in at most one place: must-have, must-not, or one Any-of group.

/** @typedef {{ inc: string, exc: string, groups: string }} TagKeys state keys for must-have, must-not and Any-of groups */

const read = (state, keys) => ({
    inc: state[keys.inc] || [],
    exc: state[keys.exc] || [],
    groups: state[keys.groups] || [],
});

/** @param {object} state @param {TagKeys} keys @returns {'inc'|'exc'|'or'|null} */
export function tagPlace(state, keys, slug) {
    const { inc, exc, groups } = read(state, keys);
    if (inc.includes(slug)) return 'inc';
    if (exc.includes(slug)) return 'exc';
    return groups.some(g => g.includes(slug)) ? 'or' : null;
}

const countTags = ({ inc, exc, groups }) => inc.length + exc.length + groups.reduce((n, g) => n + g.length, 0);

/** A group left with one tag is just a must-have. */
function collapse({ inc, exc, groups }) {
    const out = { inc: [...inc], exc: [...exc], groups: [] };
    for (const g of groups) {
        if (g.length > 1) out.groups.push([...g]);
        else if (g.length === 1 && !out.inc.includes(g[0])) out.inc.push(g[0]);
    }
    return out;
}

/**
 * @param {object} state
 * @param {TagKeys} keys
 * @param {{op: 'plus'|'minus'|'or'|'orWith'|'ungroup'|'dropGroup', tag?: string, target?: {group: number}|{tag: string}}} action
 *   dropGroup takes no tag: it removes the whole target group
 * @param {{max?: number}} [opts] most tags allowed across all three places
 * @returns {{state: object, error?: 'max'}} the input state itself when nothing changes
 */
export function applyTagOp(state, keys, { op, tag, target }, { max = 20 } = {}) {
    const before = read(state, keys);
    if (op === 'dropGroup') {
        if (!before.groups[target?.group]) return { state };
        return { state: { ...state, [keys.groups]: before.groups.filter((_, i) => i !== target.group) } };
    }
    const place = tagPlace(state, keys, tag);
    // The tag taken out of everywhere. Groups keep their positions until collapse().
    const next = {
        inc: before.inc.filter(t => t !== tag),
        exc: before.exc.filter(t => t !== tag),
        groups: before.groups.map(g => g.filter(t => t !== tag)),
    };
    const unchanged = { state };

    if (op === 'plus') {
        if (place !== 'inc') next.inc.push(tag);
    } else if (op === 'minus') {
        if (place !== 'exc') next.exc.push(tag);
    } else if (op === 'or' || op === 'ungroup') {
        if (place !== 'or') return unchanged;
    } else if (op === 'orWith' && target && 'group' in target) {
        const group = before.groups[target.group];
        if (!group || group.includes(tag)) return unchanged;
        next.groups[target.group].push(tag);
    } else if (op === 'orWith' && target && target.tag !== tag && next.inc.includes(target.tag)) {
        next.inc = next.inc.filter(t => t !== target.tag);
        next.groups.push([target.tag, tag]);
    } else {
        return unchanged;
    }

    const result = collapse(next);
    const total = countTags(result);
    if (total > max && total > countTags(before)) return { state, error: 'max' };
    return { state: { ...state, [keys.inc]: result.inc, [keys.exc]: result.exc, [keys.groups]: result.groups } };
}

/** What `slug` can be OR-ed with: the other groups, then the other must-have tags. */
export function orTargets(state, keys, slug) {
    const { inc, groups } = read(state, keys);
    return [
        ...groups.flatMap((g, i) => g.includes(slug) ? [] : [{ label: g.join(' or '), target: { group: i } }]),
        ...inc.filter(t => t !== slug).map(t => ({ label: t, target: { tag: t } })),
    ];
}
