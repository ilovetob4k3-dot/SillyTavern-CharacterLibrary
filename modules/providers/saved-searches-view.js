// Markup for the shared Saved dropdown. Pure (node-testable); wiring lives in BrowseView.

export const SAVED_EMPTY_TEXT = 'No saved searches yet. Set up a search, name it below and save it.';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** @param {Array<{name: string}>} entries @param {string} pid provider id (for ids only) */
export function renderSavedList(entries, pid) {
    if (!entries?.length) return `<div class="browse-saved-empty">${SAVED_EMPTY_TEXT}</div>`;
    return entries.map(e => `
        <div class="browse-saved-row">
            <button type="button" class="browse-saved-run" data-saved="${esc(e.name)}" title="Run this search">
                <i class="fa-solid fa-play"></i> ${esc(e.name)}
            </button>
            <button type="button" class="browse-saved-delete" data-saved="${esc(e.name)}" title="Delete this saved search">
                <i class="fa-solid fa-trash"></i>
            </button>
        </div>`).join('');
}

/** Button + dropdown; ids are <pid>SavedBtn, <pid>SavedDropdown, <pid>SavedList, <pid>SavedName, <pid>SavedSave, <pid>SavedReplace. */
export function renderSavedControl(pid) {
    const id = esc(pid);
    return `
            <div class="browse-more-filters browse-saved-wrap" style="position: relative;">
                <button id="${id}SavedBtn" class="glass-btn" title="Saved searches">
                    <i class="fa-solid fa-bookmark"></i> <span>Saved</span>
                </button>
                <div id="${id}SavedDropdown" class="dropdown-menu browse-features-dropdown browse-saved hidden">
                    <div class="dropdown-section-title">Saved searches:</div>
                    <div id="${id}SavedList"></div>
                    <div class="browse-saved-save">
                        <input type="text" id="${id}SavedName" class="glass-input-small" placeholder="Name this search" maxlength="60" autocomplete="off">
                        <button type="button" id="${id}SavedSave" class="glass-btn browse-saved-primary"><i class="fa-solid fa-floppy-disk"></i> Save</button>
                    </div>
                    <div id="${id}SavedReplace" class="browse-saved-replace hidden">
                        <span class="browse-saved-replace-text"></span>
                        <button type="button" class="glass-btn browse-saved-replace-yes">Replace</button>
                        <button type="button" class="glass-btn browse-saved-replace-no">Cancel</button>
                    </div>
                </div>
            </div>`;
}
