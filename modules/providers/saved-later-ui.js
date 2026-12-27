// Saved for later in the page: a bookmark on every card of every source and in its preview, the
// Saved for later screen (source tabs, sort, take out the cards already in the library, Undo), and
// the way in (a button beside the source picker on a computer; the phone's search bar has its own).
//
// A source takes part through four small adapters on its browse view (browse-view.js):
// savedCardAttr, savedPreviewFor(card), savedKeyOf(preview), savedInLibrary(preview); its preview
// calls offerSaveInPreview() as it opens. The list itself is saved-later.js.

import CoreAPI from '../core-api.js';
import {
    listSaved, isSaved, saveCard, unsaveCard, removeSaved, restoreSaved, savedSources, sortSaved, SAVED_LATER_MAX,
} from './saved-later.js';
import { showUndoToast } from './filter-sheet/saved-menu.js';
import { esc } from './filter-sheet/sheet-model.js';

const store = { get: (k) => CoreAPI.getSetting(k), set: (k, v) => CoreAPI.setSetting(k, v) };
const registry = () => window.ProviderRegistry;
const BTN = 'cl-save-later';
const SCREEN_ID = 'clSavedLater';
const FALLBACK_IMG = '/img/ai4.png';

const icon = (on) => `<i class="fa-${on ? 'solid' : 'regular'} fa-bookmark" aria-hidden="true"></i>`;
const savedIds = () => new Set(listSaved(store).map(c => c.id));
const text = (el) => el?.textContent?.trim() || '';
// a lazy picture keeps its address in data-src until it is on screen
const picture = (img) => [img?.dataset?.src, img?.getAttribute?.('src')].find(u => u && !u.startsWith('data:')) || '';

let started = false;

/** Everything that shows what is kept follows a change, wherever it came from. */
function changed() {
    decorateCards();
    for (const btn of document.querySelectorAll('.cl-save-later-preview')) setPreviewButton(btn);
    refreshEntry();
    if (screen) renderScreen();
    document.dispatchEvent(new CustomEvent('cl-saved-later-changed'));
}

function keep(card) {
    const r = saveCard(store, card);
    if (!r.ok) {
        CoreAPI.showToast(r.error === 'full'
            ? `Saved for later is full (${SAVED_LATER_MAX}). Take some out first.`
            : 'This card can’t be saved for later', 'warning');
        return;
    }
    window.hapticFeedback?.(10); // the filled bookmark and the count say it; no toast
    changed();
}

// ── The bookmark on cards ──

function decorateCards() {
    const root = document.getElementById('onlineView');
    const provider = registry()?.getActiveProvider?.();
    const attr = provider?.browseView?.savedCardAttr;
    if (!root || !attr) return;
    const kept = savedIds();
    for (const card of root.querySelectorAll('.browse-card')) {
        const key = card.dataset[attr];
        if (!key) continue;
        const footer = card.querySelector('.browse-card-footer') || card;
        let btn = footer.querySelector(`:scope > .${BTN}`);
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = BTN;
            footer.appendChild(btn);
        }
        setCardButton(btn, `${provider.id}:${key}`, kept.has(`${provider.id}:${key}`));
    }
}

function setCardButton(btn, id, on) {
    // unchanged buttons are left alone, so the grid's observer sees no new work
    if (btn.dataset.saveId === id && btn.getAttribute('aria-pressed') === String(on)) return;
    btn.dataset.saveId = id;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'Saved for later. Tap to take it out' : 'Save for later');
    btn.title = on ? 'Saved for later' : 'Save for later';
    btn.innerHTML = icon(on);
}

function faceOfCard(card) {
    return {
        name: text(card.querySelector('.browse-card-name')),
        creator: text(card.querySelector('.browse-card-creator-link, .browse-card-creator')),
        image: picture(card.querySelector('.browse-card-image img')),
    };
}

function toggleCard(card) {
    const provider = registry()?.getActiveProvider?.();
    const view = provider?.browseView;
    const key = view?.savedCardAttr && card.dataset[view.savedCardAttr];
    if (!key) return;
    if (isSaved(store, provider.id, key)) {
        unsaveCard(store, provider.id, key);
        window.hapticFeedback?.(8);
        changed();
        return;
    }
    const preview = view.savedPreviewFor?.(card);
    if (!preview) return CoreAPI.showToast('This card can’t be saved for later', 'warning');
    keep({ providerId: provider.id, providerName: provider.name, key, preview, ...faceOfCard(card) });
}

// ── The button in a preview ──

/** A source's preview calls this as it opens a card, so it can be saved from there too. */
export function offerSaveInPreview(view, preview) {
    const modal = view?.previewModalId && document.getElementById(view.previewModalId);
    const controls = modal?.querySelector('.modal-controls');
    const provider = view?.provider;
    const key = view?.savedKeyOf?.(preview);
    let btn = controls?.querySelector('.cl-save-later-preview');
    if (!controls || !provider || key == null || key === '') {
        btn?.remove();
        return;
    }
    if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'action-btn secondary cl-save-later-preview';
        btn.addEventListener('click', () => togglePreview(btn));
        controls.insertBefore(btn, controls.querySelector('.action-btn.primary, .close-btn'));
    }
    btn._clSave = { view, preview, providerId: provider.id, providerName: provider.name, key: String(key) };
    setPreviewButton(btn);
}

function setPreviewButton(btn) {
    const s = btn._clSave;
    if (!s) return;
    const on = isSaved(store, s.providerId, s.key);
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Saved for later. Tap to take it out' : 'Keep this card to come back to, without downloading it';
    // a phone shows the bookmark alone (library-mobile.css)
    btn.innerHTML = `${icon(on)} <span class="cl-save-later-text">${on ? 'Saved' : 'Save for later'}</span>`;
}

function togglePreview(btn) {
    const s = btn._clSave;
    if (!s) return;
    if (isSaved(store, s.providerId, s.key)) {
        unsaveCard(store, s.providerId, s.key);
        changed();
        return;
    }
    const header = btn.closest('.modal-header') || btn.closest('.modal-overlay, .modal-glass') || document;
    let face = {
        name: text(header.querySelector('h2')),
        creator: text(header.querySelector('.browse-char-meta a, .browse-char-meta')).replace(/^by\s+/i, ''),
        image: picture(header.querySelector('.browse-char-avatar')),
    };
    if (!face.name) {
        // not filled in yet: the card in the grid knows
        const card = [...document.querySelectorAll('#onlineView .browse-card')].find(c => c.dataset[s.view.savedCardAttr] === s.key);
        if (card) face = faceOfCard(card);
    }
    keep({ providerId: s.providerId, providerName: s.providerName, key: s.key, preview: s.preview, ...face });
}

// ── The Saved for later screen ──

/** @type {null | { overlay: HTMLElement, sheet: HTMLElement, body: HTMLElement, tab: string, sort: string, lifted: Set<HTMLElement>, observer?: MutationObserver, opener: Element | null }} */
let screen = null;

export function openSavedScreen() {
    if (screen) return;
    document.getElementById(SCREEN_ID)?.remove(); // one still sliding out
    const phone = document.documentElement.classList.contains('cl-mobile');
    const overlay = document.createElement('div');
    overlay.id = SCREEN_ID;
    overlay.className = `${phone ? 'mobile-sheet-overlay' : 'fs-panel-overlay'} cl-saved-overlay hidden`;
    overlay.innerHTML = `<div class="${phone ? 'mobile-sheet-backdrop' : 'fs-backdrop'}"></div>
        <div class="${phone ? 'mobile-sheet' : 'fs-panel'} cl-saved-sheet" role="dialog" aria-modal="true" aria-label="Saved for later" tabindex="-1">
            ${phone ? '<div class="mobile-sheet-handle"></div>' : ''}
            <div class="cl-saved-header">
                <div class="cl-saved-title">Saved for later</div>
                <button type="button" class="cl-saved-close" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="cl-saved-body"></div>
        </div>`;
    document.body.appendChild(overlay);
    const sheet = overlay.querySelector('.cl-saved-sheet');
    screen = { overlay, sheet, body: overlay.querySelector('.cl-saved-body'), tab: '', sort: 'newest', lifted: new Set(), opener: document.activeElement };

    overlay._closeFn = closeSavedScreen; // drag-to-dismiss (library-mobile.js)
    overlay.firstElementChild.addEventListener('click', closeSavedScreen);
    overlay.querySelector('.cl-saved-close').addEventListener('click', closeSavedScreen);
    overlay.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        closeSavedScreen();
    });
    screen.body.addEventListener('click', onScreenClick);
    screen.body.addEventListener('change', (e) => {
        if (!e.target.matches('.cl-saved-sort')) return;
        screen.sort = e.target.value;
        renderScreen();
    });

    renderScreen();
    overlay.classList.remove('hidden');
    sheet.focus({ preventScroll: true });
    sheet.offsetHeight; // reflow, so the slide-in animates
    requestAnimationFrame(() => sheet.classList.add('open'));

    if (phone) {
        // CL's Back stack closes a phone sheet by sliding it down (taking .open off) and hiding the
        // overlay: either one closes this screen
        const own = screen;
        own.observer = new MutationObserver((records) => {
            const slidDown = records.some(r => r.target === sheet && /(^|\s)open(\s|$)/.test(r.oldValue || '') && !sheet.classList.contains('open'));
            if (screen === own && (overlay.classList.contains('hidden') || slidDown)) closeSavedScreen();
        });
        own.observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
        own.observer.observe(sheet, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        window.pushOverlayGuard?.();
    }
}

export function closeSavedScreen() {
    if (!screen) return;
    const { overlay, sheet, lifted, observer, opener } = screen;
    screen = null;
    observer?.disconnect();
    for (const m of lifted) m.style.removeProperty('z-index');
    sheet.classList.remove('open');
    overlay.classList.add('hidden', 'cl-saved-closing');
    setTimeout(() => overlay.remove(), 300);
    if (opener?.isConnected) opener.focus?.({ preventScroll: true });
}

function renderScreen() {
    const all = listSaved(store);
    const sources = savedSources(all);
    if (screen.tab && !sources.some(s => s.providerId === screen.tab)) screen.tab = '';
    const shown = sortSaved(screen.tab ? all.filter(c => c.providerId === screen.tab) : all, screen.sort);
    const owned = shown.filter(c => inLibrary(c));

    const tab = (providerId, label, count) => `<button type="button" class="cl-saved-tab" role="tab" data-provider="${esc(providerId)}" aria-selected="${screen.tab === providerId}">${esc(label)} · ${count}</button>`;
    const sort = [['newest', 'Newest saved'], ['oldest', 'Oldest saved'], ['name', 'Name']]
        .map(([v, l]) => `<option value="${v}"${screen.sort === v ? ' selected' : ''}>${l}</option>`).join('');

    screen.body.innerHTML = all.length ? `
        <div class="cl-saved-tabs" role="tablist" aria-label="Sources">${tab('', 'All', all.length)}${sources.map(s => tab(s.providerId, s.name, s.count)).join('')}</div>
        <div class="cl-saved-tools">
            <label class="cl-saved-sort-label">Sort <select class="cl-saved-sort">${sort}</select></label>
            ${owned.length ? `<button type="button" class="cl-saved-owned">Take out the ${owned.length} already in your library</button>` : ''}
        </div>
        <div class="cl-saved-grid">${shown.map(savedCardHtml).join('')}</div>`
        : '<div class="cl-saved-empty">Nothing saved yet. Tap the bookmark on a card to keep it here for later.</div>';
}

function savedCardHtml(c) {
    const meta = [c.creator, c.providerName].filter(Boolean).join(' · ');
    return `<div class="cl-saved-card" data-save-id="${esc(c.id)}">
        <button type="button" class="cl-saved-open" aria-label="Open ${esc(c.name || 'card')}">
            <img class="cl-saved-img" src="${esc(c.image || FALLBACK_IMG)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
            <span class="cl-saved-name">${esc(c.name || 'Untitled')}</span>
            ${meta ? `<span class="cl-saved-meta">${esc(meta)}</span>` : ''}
        </button>
        <button type="button" class="${BTN}" data-save-id="${esc(c.id)}" aria-pressed="true" aria-label="${esc(`Take “${c.name}” out of Saved for later`)}" title="Take it out of Saved for later">${icon(true)}</button>
    </div>`;
}

function inLibrary(c) {
    try {
        return !!registry()?.getProvider?.(c.providerId)?.browseView?.savedInLibrary?.(c.preview);
    } catch {
        return false;
    }
}

function onScreenClick(e) {
    const tab = e.target.closest('.cl-saved-tab');
    if (tab) {
        screen.tab = tab.dataset.provider;
        return renderScreen();
    }
    if (e.target.closest('.cl-saved-owned')) {
        const ids = sortSaved(listSaved(store, screen.tab ? { providerId: screen.tab } : {})).filter(inLibrary).map(c => c.id);
        const gone = removeSaved(store, ids);
        changed();
        showUndoToast(`Took out ${gone.length} already in your library`, () => { restoreSaved(store, gone); changed(); });
        return;
    }
    const open = e.target.closest('.cl-saved-open');
    if (open) return openSaved(open.closest('.cl-saved-card').dataset.saveId);
}

/** The bookmark on the screen (the page-wide click handler sends it here). */
function takeOutFromScreen(btn) {
    const id = btn.dataset.saveId;
    const gone = removeSaved(store, [id]);
    if (!gone.length) return;
    changed();
    showUndoToast(`Took “${gone[0].name}” out of Saved for later`, () => { restoreSaved(store, gone); changed(); });
}

function openSaved(id) {
    const c = listSaved(store).find(x => x.id === id);
    const provider = c && registry()?.getProvider?.(c.providerId);
    if (!provider?.openPreview) return CoreAPI.showToast(`${c?.providerName || 'That source'} isn’t available right now`, 'warning');
    provider.openPreview(c.preview);
    // the preview opens above this screen; it goes back down when the screen closes
    const modal = provider.browseView?.previewModalId && document.getElementById(provider.browseView.previewModalId);
    if (modal && screen) {
        const z = parseInt(getComputedStyle(screen.overlay).zIndex, 10) || 1200;
        // important: the phone stylesheet holds every .modal-overlay at 200 !important
        modal.style.setProperty('z-index', String(z + 1), 'important');
        screen.lifted.add(modal);
    }
}

// ── The way in on a computer, and for the phone layer ──

function refreshEntry() {
    const n = listSaved(store).length;
    const label = document.querySelector('#savedForLaterBtn .cl-saved-entry-label');
    if (label) label.textContent = n ? `Saved for later · ${n}` : 'Saved for later';
}

function addEntry() {
    const area = document.getElementById('onlineFilterArea');
    const picker = document.getElementById('providerSelectorArea');
    if (!area || !picker || document.getElementById('savedForLaterBtn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'savedForLaterBtn';
    btn.className = 'glass-btn cl-saved-entry';
    btn.title = 'Cards kept to come back to, without downloading them';
    btn.innerHTML = `${icon(true)} <span class="cl-saved-entry-label">Saved for later</span>`;
    btn.addEventListener('click', openSavedScreen);
    picker.after(btn);
    refreshEntry();
}

/** Once, when the sources are in: bookmarks on cards as they render, the entry button, window.clSavedForLater. */
export function initSavedLater() {
    if (started) return;
    started = true;
    // capture: a bookmark tap must not also open the card under it
    document.addEventListener('click', (e) => {
        const btn = e.target.closest?.(`.${BTN}`);
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        if (btn.closest(`#${SCREEN_ID}`)) return takeOutFromScreen(btn);
        const card = btn.closest('.browse-card');
        if (card) toggleCard(card);
    }, true);

    const root = document.getElementById('onlineView');
    if (root) {
        let queued = false;
        new MutationObserver(() => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; decorateCards(); });
        }).observe(root, { childList: true, subtree: true });
    }
    addEntry();
    decorateCards();
    window.clSavedForLater = { open: openSavedScreen, close: closeSavedScreen, count: () => listSaved(store).length };
}
