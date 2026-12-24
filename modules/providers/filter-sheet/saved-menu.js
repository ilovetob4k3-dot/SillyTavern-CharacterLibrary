// The saved-search menu, its name box and the Undo toast for a BrowseView that uses the filter sheet.
// `view` is that BrowseView: the menu calls back into it for the actual save / rename / delete.

import CoreAPI from '../../core-api.js';
import { esc } from './sheet-model.js';
import { isEscape } from './filter-sheet.js';

const UNDO_MS = 6000;

/** CL's toasts take no buttons, so this one is built here, in the same container and style. */
export function showUndoToast(message, onUndo) {
    const container = document.getElementById('toastContainer');
    if (!container) return CoreAPI.showToast(message, 'info');
    // One Undo at a time: an older one (an Update, then a Delete) would undo something already gone.
    for (const old of container.querySelectorAll('.fs-undo-toast')) old.remove();
    const toast = document.createElement('div');
    toast.className = 'toast info fs-undo-toast';
    toast.innerHTML = `<div class="toast-message">${esc(message)}</div><button type="button" class="fs-undo">Undo</button>`;
    const timer = setTimeout(() => toast.remove(), UNDO_MS);
    toast.querySelector('button').addEventListener('click', () => {
        clearTimeout(timer);
        toast.remove();
        onUndo();
    });
    container.appendChild(toast);
}

export function openSaveNew(view, anchor = document.activeElement) {
    const menu = buildMenu(view, 'Save this search', anchor);
    if (menu) showNameForm(view, menu, '', (name, replace) => view._saveSearchAs(name, replace));
}

export function openSavedMenu(view, name, anchor = document.activeElement) {
    const menu = buildMenu(view, name, anchor);
    if (!menu) return;
    const actions = [
        ['Run', 'fa-play', () => {
            view._runSaved(name);
            if (view._sheet?.isOpen()) view._sheet.reload();
        }],
        ['Update with current filters', 'fa-floppy-disk', () => view._saveSearchAs(name, true)],
        ['Rename', 'fa-pen', null],
        ['Duplicate', 'fa-copy', () => view._duplicateSaved(name)],
        ['Delete', 'fa-trash', () => view._deleteSaved(name)],
    ];
    for (const [label, icon, run] of actions) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'fs-menu-item';
        item.innerHTML = `<i class="fa-solid ${icon}"></i> ${label}`;
        item.addEventListener('click', () => {
            if (!run) {
                showNameForm(view, menu, name, (next) => (view._renameSaved(name, next) ? 'saved' : 'kept'));
                return;
            }
            closeSavedMenu(view);
            run();
        });
        menu.body.appendChild(item);
    }
    menu.place();
    menu.body.querySelector('button').focus({ preventScroll: true });
}

/** Swaps the menu's content for a name box. `submit` returns 'saved', 'exists' (ask to replace) or other. */
function showNameForm(view, menu, value, submit) {
    menu.body.innerHTML = `
        <input type="text" class="fs-menu-input" maxlength="60" aria-label="Name" placeholder="Name this search" autocomplete="off">
        <div class="fs-menu-replace hidden"></div>
        <div class="fs-menu-actions">
            <button type="button" class="fs-menu-cancel">Cancel</button>
            <button type="button" class="fs-menu-save">Save</button>
        </div>`;
    const input = menu.body.querySelector('input');
    const replace = menu.body.querySelector('.fs-menu-replace');
    const save = menu.body.querySelector('.fs-menu-save');
    input.value = value;
    let confirming = false;
    const go = () => {
        const result = submit(input.value, confirming);
        if (result === 'saved') return closeSavedMenu(view);
        if (result !== 'exists') return;
        confirming = true;
        replace.textContent = `Replace “${input.value.trim()}”?`;
        replace.classList.remove('hidden');
        save.textContent = 'Replace';
    };
    input.addEventListener('input', () => {
        confirming = false;
        replace.classList.add('hidden');
        save.textContent = 'Save';
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); }
    });
    save.addEventListener('click', go);
    menu.body.querySelector('.fs-menu-cancel').addEventListener('click', () => closeSavedMenu(view));
    menu.place();
    input.focus({ preventScroll: true });
}

/** A bottom sheet on phones, a popover by the anchor on wider screens. Null when one is already up. */
function buildMenu(view, title, anchor) {
    const m = view._menu;
    if (m && !m.classList.contains('hidden') && !m.classList.contains('cl-sheet-closing')) return null;
    view._menu?.remove(); // one that Android back hid, or is still sliding down
    const phone = document.documentElement.classList.contains('cl-mobile');
    const rect = anchor && anchor !== document.body ? anchor.getBoundingClientRect?.() : null;
    const overlay = document.createElement('div');
    overlay.id = `${view.provider.id}SavedMenu`;
    overlay.className = phone ? 'mobile-sheet-overlay' : 'fs-menu-overlay';
    overlay.innerHTML = `
        <div class="${phone ? 'mobile-sheet-backdrop' : 'fs-menu-backdrop'}"></div>
        <div class="${phone ? 'mobile-sheet fs-menu' : 'fs-popover fs-menu'}" role="dialog">
            ${phone ? '<div class="mobile-sheet-handle"></div>' : ''}
            <div class="fs-menu-title">${esc(title)}</div>
            <div class="fs-menu-body"></div>
        </div>`;
    const [backdrop, box] = overlay.children;
    // Above the filter sheet, or whatever else is on top
    let topZ = 1200;
    document.querySelectorAll('.cl-modal.visible, .modal-glass:not(.hidden), .mobile-sheet-overlay:not(.hidden), .fs-panel-overlay:not(.hidden)').forEach(el => {
        const z = parseInt(getComputedStyle(el).zIndex, 10);
        if (z > topZ) topZ = z;
    });
    overlay.style.zIndex = String(topZ + 1);
    overlay._closeFn = () => closeSavedMenu(view); // drag-to-dismiss
    // Only a press that began on the backdrop: the release of a long-press must not shut the menu.
    let pressed = false;
    backdrop.addEventListener('pointerdown', () => { pressed = true; });
    backdrop.addEventListener('click', () => { if (pressed) closeSavedMenu(view); });
    overlay.addEventListener('keydown', (e) => {
        if (!isEscape(e)) return; // an IME's Escape only cancels what is being composed
        e.stopPropagation();
        closeSavedMenu(view);
    });
    document.body.appendChild(overlay);
    view._menu = overlay;
    // where focus goes back to when the menu closes (the sheet's row, or the Saved button)
    const from = document.activeElement;
    view._menuOpener = from && from !== document.body && !overlay.contains(from) ? from : (anchor !== document.body ? anchor : null);
    if (phone) {
        box.offsetHeight; // reflow, so the slide-in animates
        requestAnimationFrame(() => box.classList.add('open'));
        window.pushOverlayGuard?.();
    }
    const place = () => {
        if (phone) return;
        const { offsetWidth: w, offsetHeight: h } = box;
        const left = rect ? rect.left : (window.innerWidth - w) / 2;
        const top = !rect ? (window.innerHeight - h) / 2
            : rect.bottom + 4 + h <= window.innerHeight ? rect.bottom + 4 : rect.top - 4 - h;
        box.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
        box.style.top = `${Math.max(8, top)}px`;
    };
    return { body: box.querySelector('.fs-menu-body'), place };
}

export function closeSavedMenu(view) {
    const hadFocus = !!view._menu?.contains(document.activeElement);
    view._menu?.remove();
    view._menu = null;
    const back = view._menuOpener;
    view._menuOpener = null;
    if (hadFocus && back?.isConnected && back.offsetParent !== null && typeof back.focus === 'function') back.focus({ preventScroll: true });
}
