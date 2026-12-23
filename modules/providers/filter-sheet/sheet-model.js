// Chips strip, saved-search row and state decisions for the shared filter sheet.
// Pure (node-testable); wiring lives in the sheet controller.

/** @typedef {{ id: string, label: string, tone: 'include'|'exclude'|'neutral'|'default', patch: object, sticky?: boolean }} Chip
 *  `patch` is merged into the state when the chip's ✕ is tapped. A sticky chip is a Features toggle:
 *  it stays as the user leaves it, so Clear all does not clear it. */

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Chips the user set, as opposed to the source's own defaults. @param {Chip[]} chips */
export function realChipCount(chips) {
    return chips.filter(c => c.tone !== 'default').length;
}

/** Two or more chips that Clear all would clear: neither defaults nor sticky. @param {Chip[]} chips */
export function showClearAll(chips) {
    return chips.filter(c => c.tone !== 'default' && !c.sticky).length >= 2;
}

/**
 * Copies of `chips`, those whose patch touches only `keys` (a source's Features keys) marked sticky.
 * @param {Chip[]} chips @param {string[]} keys @returns {Chip[]}
 */
export function markSticky(chips, keys) {
    const sticky = new Set(keys || []);
    return chips.map((c) => {
        const touched = Object.keys(c.patch || {});
        return touched.length && touched.every(k => sticky.has(k)) ? { ...c, sticky: true } : c;
    });
}

/** @param {Chip[]} chips @param {{defaultLine?: string, editedName?: string}} opts */
export function renderChipStrip(chips, { defaultLine, editedName } = {}) {
    if (!chips.length && !editedName) return `<div class="fs-default-line">${esc(defaultLine)}</div>`;
    let html = chips.map(c =>
        `<span class="fs-chip fs-chip--${esc(c.tone)}" data-chip="${esc(c.id)}">${esc(c.label)}`
        + `<button type="button" class="fs-chip-x" data-chip-x="${esc(c.id)}" aria-label="Remove ${esc(c.label)}">`
        + `<i class="fa-solid fa-xmark"></i></button></span>`).join('');
    if (showClearAll(chips)) html += '<button type="button" class="fs-clear-all">Clear all</button>';
    if (editedName) html += `<span class="fs-edited">“${esc(editedName)}” · edited <button type="button" class="fs-update">Update</button></span>`;
    return html;
}

/** Tapping the running saved search again turns it off, unless it has been edited since. @returns {'run'|'off'} */
export function savedTapAction({ tapped, activeName, isEdited }) {
    return tapped === activeName && !isEdited ? 'off' : 'run';
}

/** @param {Array<{name: string}>} entries in listSearches order @param {string|null} activeName */
export function renderSavedRow(entries, activeName) {
    return (entries || []).map(e =>
        `<button type="button" class="fs-saved-chip" data-saved="${esc(e.name)}" aria-pressed="${e.name === activeName}">${esc(e.name)}</button>`,
    ).join('') + '<button type="button" class="fs-saved-new">+ Save</button>';
}

/** True when two states are the same once normalised. */
export function sameState(a, b, normalize) {
    return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}
