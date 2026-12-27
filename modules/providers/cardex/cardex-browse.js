// CardexBrowseView - cardex.zip browse/search UI for the Online tab
//
// Search and every filter live on the shared filter sheet (cardex-sheet.js for its sections and
// lookups, cardex-filters.js for the state). Saved searches and the last search live in CL's
// settings (ST extension settings), so they follow the ST account.

import { BrowseView } from '../browse-view.js';
import { migrateCardexPresets, getSearch } from '../saved-browse-state.js';
import CoreAPI from '../../core-api.js';
import { IMG_PLACEHOLDER, formatNumber, skeletonLines, deferCall, finishBrowseImport, renderBrowseError } from '../provider-utils.js';
import {
    CARDEX_SORTS, CARDEX_SOURCES, CARDEX_PAGE_SIZE,
    searchCardex, fetchCardexCard, cardexCardPageUrl, cardexSearchPageUrl, CARDEX_LOREBOOK_REFUSAL,
} from './cardex-api.js';
import { normalizeCardexState, countCardexFilters } from './cardex-filters.js';
import { cardexSheetSpec, rememberAuthorNames, onCardexSheetOpen, cardexCountFor, cardexKnownCount, cardexBrowsableCount, forgetCardexCount } from './cardex-sheet.js';

const PROVIDER_ID = 'cardexzip';
const SETTING_LAST = 'cardexLastSearch';
const SETTING_RESTORE = 'cardexRestoreLast';

const {
    onElement: on,
    showToast,
    escapeHtml,
    debugLog,
    getSetting,
    setSetting,
    checkCharacterForDuplicatesAsync,
    showPreImportDuplicateWarning,
    deleteCharacter,
    getCharacterGalleryId,
    renderCreatorNotesSecure,
    cleanupCreatorNotesContainer,
    getProviderExcludeTags,
    renderSkeletonGrid,
} = CoreAPI;

const savedStore = { get: (k) => getSetting(k), set: (k, v) => setSetting(k, v) };

// Names of v1 saved searches whose dropped parts were already reported this session
const droppedToldFor = new Set();

const FIELD_NAMES = {
    author: 'the author (cardex now needs one picked from its list)',
    authors: 'some authors', tags: 'some tags', anyTags: 'some "any of" tags', notTags: 'some excluded tags',
    source: 'some sources', notSource: 'some excluded sources', sort: 'the sort', kind: 'the kind', nsfw: 'the NSFW choice',
    minTokens: 'the minimum tokens', maxTokens: 'the maximum tokens', fields: '"search in"', mode: 'the search mode',
    added: 'the added date', created: 'the created date', authorMode: 'the author mode',
};

// ========================================
// STATE
// ========================================

let cdxSearch = normalizeCardexState({}).state; // the v2 state in force (Features keys included)
let cdxRows = [];
let cdxPage = 1;             // the last page whose rows are in cdxRows
let cdxRowsKey = null;       // the normalised search cdxRows belong to
let cdxFirstPagePending = false; // a page-1 load started and has not landed (or was cut off)
let cdxHasMore = true;
let cdxAllHidden = false;     // page 1 came back, but CL's own filters hid every card
let cdxIsLoading = false;
let cdxLoadToken = 0;
let cdxCountToken = 0;
let cdxGridRenderedCount = 0;
let cdxSelected = null;     // the row the preview shows
let cdxDetail = null;       // its full card, once read
let cdxDetailToken = 0;
let cdxDetailPromise = null;
let cdxRestored = false;    // this session started from the last search, so the default sort stays out of it
let cdxSessionStarted = false;

let view; // module-scoped BrowseView instance reference (set once in constructor)

// ========================================
// THE LAST SEARCH
// ========================================

function restoreLastEnabled() {
    return getSetting(SETTING_RESTORE) !== false;
}

function rememberLast() {
    setSetting(SETTING_LAST, normalizeCardexState(cdxSearch).state);
}

/**
 * The last search (v1 or v2) when "Come back to my last search" is on, else the defaults. Parts it
 * could not keep are named once, as a saved search does; it is then kept as it now is.
 */
function startingSearch() {
    const last = restoreLastEnabled() ? getSetting(SETTING_LAST) : null;
    cdxRestored = !!(last && typeof last === 'object');
    const { state, dropped } = normalizeCardexState(cdxRestored ? last : {});
    if (cdxRestored && dropped.length) {
        setSetting(SETTING_LAST, state);
        showToast(`Your last cardex search was saved by an older version; left out: ${dropped.map(k => FIELD_NAMES[k] || k).join(', ')}`, 'warning', 6000);
    }
    return state;
}

// ========================================
// THE TOOLBAR, THE RESULT LINE AND RUNNING A SEARCH
// ========================================

/** The inline search box, the Filters badge and "Open on cardex" follow cdxSearch. */
function syncToolbar() {
    const input = document.getElementById('cdxSearchInput');
    if (input && input.value.trim() !== cdxSearch.q) input.value = cdxSearch.q;
    document.getElementById('cdxClearSearchBtn')?.classList.toggle('hidden', !cdxSearch.q);
    const label = document.getElementById('cdxFiltersBtnLabel');
    if (label) {
        const count = countCardexFilters(cdxSearch);
        label.textContent = count > 0 ? `Filters (${count})` : 'Filters';
    }
    const a = document.getElementById('cdxOpenSearchOnSite');
    if (a) a.href = cardexSearchPageUrl(cdxSearch);
}

/** The filters CL applies itself after cardex answers, by name (empty when none is on). */
function clientFilterNames(search = cdxSearch) {
    const names = [];
    if (search.hideOwned) names.push('Hide owned');
    if (search.hidePossible) names.push('Hide possible matches');
    if ((getProviderExcludeTags(PROVIDER_ID) || []).length) names.push('your excluded tags');
    return names;
}

/**
 * "N cards" for the search in force. cardex counts before CL's own filters, so with any of them on
 * the line says the count is cardex's; and when cardex pages through fewer cards than it counts,
 * it says how many can be browsed.
 */
function resultLineText(text) {
    if (!text) return '';
    const hiding = text !== '0' && clientFilterNames().length > 0;
    const cards = text === '0' ? 'No cards' : `${text} card${text === '1' ? '' : 's'}${hiding ? ' on cardex' : ''}`;
    const parts = [cards];
    if (hiding) parts.push('your filters hide some here');
    const browsable = view ? cardexBrowsableCount(view, cdxSearch) : null;
    if (browsable != null) parts.push(`the first ${Number(browsable).toLocaleString('en-US')} can be browsed`);
    const saved = view?._activeSaved && !view._isEdited?.() ? ` · from “${view._activeSaved}”` : '';
    return parts.join(' · ') + saved;
}

/** "N cards" for the search in force, from cardex's count (cached when the sheet already asked). */
function refreshResultLine() {
    const line = () => document.getElementById(`${PROVIDER_ID}ResultLine`);
    const state = cdxSearch;
    const token = ++cdxCountToken;
    const known = cardexKnownCount(view, state);
    if (line()) line().textContent = resultLineText(known);
    if (known !== undefined) return;
    cardexCountFor(view, state).then((text) => {
        if (token !== cdxCountToken) return;
        const el = line();
        if (el) el.textContent = resultLineText(text);
    }).catch((err) => debugLog('[cardexBrowse] count failed', err?.message));
}

/** Rewrites the line from a count already known; a count still on its way labels it when it lands. */
function relabelResultLine() {
    const el = document.getElementById(`${PROVIDER_ID}ResultLine`);
    const known = view && cardexKnownCount(view, cdxSearch);
    if (el && known !== undefined) el.textContent = resultLineText(known);
}

/** Runs cdxSearch from page 1 and remembers it. */
function runSearch() {
    syncToolbar();
    rememberLast();
    cardexBrowseView?.rememberFeatures();
    loadCharacters(false);
    refreshResultLine();
    cardexBrowseView?.refreshSheetTop();
}

/** The inline search box (desktop toolbar, and the phone's search overlay through it). */
function runTypedSearch() {
    const q = (document.getElementById('cdxSearchInput')?.value ?? '').trim();
    cdxSearch = normalizeCardexState({ ...cdxSearch, q }).state;
    runSearch();
}

// ========================================
// LOCAL LIBRARY LOOKUP
// ========================================

function isCharInLocalLibrary(row) {
    if (row.slug && view._lookup.byProviderId.has(String(row.slug))) return true;
    const name = (row.name || '').toLowerCase().trim();
    const creator = (row.author || '').toLowerCase().trim();
    return !!(name && creator && view._lookup.byNameAndCreator.has(`${name}|${creator}`));
}

function isCharPossibleMatchObj(row) {
    if (isCharInLocalLibrary(row)) return false;
    return view.isCharPossibleMatch(row.name || '', row.author || '');
}

// ========================================
// CARD RENDERING
// ========================================

function sourceLabel(value) {
    return CARDEX_SOURCES.find(s => s.value === value)?.label || value || '';
}

function createCardexCard(row) {
    const name = row.name || 'Unnamed';
    const inLibrary = isCharInLocalLibrary(row);
    const tier = inLibrary ? null : view.getPossibleMatchTier(row.name || '', row.author || '');
    const possible = !!tier?.show;

    const badges = [];
    if (inLibrary) {
        badges.push('<span class="browse-feature-badge in-library" title="In Your Library"><i class="fa-solid fa-check"></i></span>');
    } else if (possible) {
        badges.push(`<span class="browse-feature-badge possible-library pl-${tier.tier}" title="${escapeHtml(tier.tooltip)}"><i class="fa-solid fa-check"></i></span>`);
    }
    if (row.nsfw) badges.push('<span class="browse-feature-badge cdx-nsfw-badge" title="NSFW">18+</span>');
    if (row.kind === 'lorebook') badges.push('<span class="browse-feature-badge" title="Lorebook"><i class="fa-solid fa-book"></i></span>');

    const picture = row.thumb || row.image || '/img/ai4.png';
    const cardClass = inLibrary ? 'browse-card in-library' : possible ? 'browse-card possible-library' : 'browse-card';
    const src = sourceLabel(row.authorSource);
    const tags = row.tags.slice(0, 3);

    return `
        <div class="${cardClass}" data-cdx-slug="${escapeHtml(row.slug)}" ${row.tagline ? `title="${escapeHtml(row.tagline)}"` : ''}>
            <div class="browse-card-image">
                <img data-src="${escapeHtml(picture)}" src="${IMG_PLACEHOLDER}" alt="${escapeHtml(name)}" decoding="async" fetchpriority="low" onerror="this.dataset.failed='1';this.src='/img/ai4.png'">
                ${badges.length ? `<div class="browse-feature-badges">${badges.join('')}</div>` : ''}
            </div>
            <div class="browse-card-body">
                <div class="browse-card-name">${escapeHtml(name)}</div>
                ${row.author ? `<span class="browse-card-creator-link" data-author="${escapeHtml(row.author)}"${row.authorHandle && row.authorSource ? ` data-author-id="${escapeHtml(`${row.authorSource}/${row.authorHandle}`)}" title="Show more by ${escapeHtml(row.author)}"` : ''}>${escapeHtml(row.author)}</span>` : ''}
                ${src ? `<span class="cdx-card-source">${escapeHtml(src)}</span>` : ''}
                <div class="browse-card-tags">
                    ${tags.map(t => `<span class="browse-card-tag" title="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join('')}
                </div>
            </div>
            <div class="browse-card-footer">
                <span class="browse-card-stat" title="Popularity on its site"><i class="fa-solid fa-fire"></i> ${row.popularity == null ? '?' : formatNumber(row.popularity)}</span>
                <span class="browse-card-stat" title="Token budget"><i class="fa-solid fa-coins"></i> ${row.tokens == null ? '?' : formatNumber(row.tokens)}</span>
            </div>
        </div>
    `;
}

function renderGrid(rows, append = false) {
    const grid = document.getElementById('cdxGrid');
    if (!grid) return;
    if (!append) {
        grid.innerHTML = '';
        cdxGridRenderedCount = 0;
    }
    grid.insertAdjacentHTML('beforeend', rows.slice(cdxGridRenderedCount).map(createCardexCard).join(''));
    cdxGridRenderedCount = rows.length;
    cardexBrowseView.observeImages(grid);
    cardexBrowseView.updateLoadMoreVisibility('cdxLoadMore', cdxHasMore, cdxRows.length > 0 || cdxAllHidden);
}

// Settings > Online exclude tags and the Library checkboxes, on the client
function passesClientFilters(rows, search = cdxSearch) {
    const exclude = (getProviderExcludeTags(PROVIDER_ID) || []).map(t => String(t).toLowerCase());
    return rows.filter(r => {
        if (exclude.length && r.tags.some(t => exclude.includes(t.toLowerCase()))) return false;
        if (search.hideOwned && isCharInLocalLibrary(r)) return false;
        if (search.hidePossible && isCharPossibleMatchObj(r)) return false;
        return true;
    });
}

/** The rows whose slug `seen` does not hold yet, each once; `seen` takes their slugs. */
function unseenRows(rows, seen) {
    return rows.filter(r => !seen.has(r.slug) && !!seen.add(r.slug));
}

function showNotice(html) {
    const el = document.getElementById('cdxNotice');
    if (!el) return;
    el.innerHTML = html || '';
    el.classList.toggle('hidden', !html);
}

// ========================================
// SEARCH / LOAD
// ========================================

const searchKey = (search) => JSON.stringify(normalizeCardexState(search).state);

/** Whether cdxRows are not the search in force: another search's, or a first page that never landed. */
function rowsAreStale() {
    return cdxFirstPagePending || cdxRowsKey !== searchKey(cdxSearch);
}

/**
 * Page 1 of cdxSearch, or with `append` the page after the last one shown. cdxPage, cdxRows and the
 * search they belong to change only when the answer lands, so a load cut off (leaving the Online
 * view drops it) leaves them as they were.
 */
async function loadCharacters(append = false) {
    if (append && cdxIsLoading) return;
    const thisToken = ++cdxLoadToken;
    cdxIsLoading = true;
    const search = cdxSearch;
    let page = append ? cdxPage + 1 : 1;
    if (!append) cdxFirstPagePending = true;
    const dropped = () => thisToken !== cdxLoadToken || !delegatesInitialized;

    const grid = document.getElementById('cdxGrid');
    const loadMoreBtn = document.getElementById('cdxLoadMoreBtn');
    if (!append && grid) renderSkeletonGrid(grid);
    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
    }

    try {
        let { rows, hasMore, unknownTags, author } = await searchCardex(search, page);
        if (dropped()) return;
        if (author && rememberAuthorNames(view, [{ authorSource: author.id.split('/')[0], authorHandle: author.id.slice(author.id.indexOf('/') + 1), author: author.name }], search.authors)) {
            cardexBrowseView.refreshSheetTop();
        }
        let fetched = rows.length;   // before CL's own filters

        const filtering = search.hideOwned || search.hidePossible || (getProviderExcludeTags(PROVIDER_ID) || []).length > 0;
        // a chosen author's chip shows the name once a card of theirs is seen
        if (rememberAuthorNames(view, rows, search.authors)) cardexBrowseView.refreshSheetTop();
        // a card ingested between two requests shifts the list: each card once, across the pages
        const seen = new Set(append ? cdxRows.map(r => r.slug) : []);
        rows = unseenRows(passesClientFilters(rows, search), seen);

        // A page the client filters thinned is topped up from the next ones, two at most
        let autoFetches = 0;
        while (filtering && hasMore && rows.length < CARDEX_PAGE_SIZE && autoFetches < 2) {
            autoFetches++;
            const more = await searchCardex(search, page + 1).catch(() => null);
            if (dropped()) return;
            if (!more) break;
            page++;
            fetched += more.rows.length;
            rememberAuthorNames(view, more.rows);
            rows = rows.concat(unseenRows(passesClientFilters(more.rows, search), seen));
            hasMore = more.hasMore;
        }

        if (!append) {
            showNotice(unknownTags.length
                ? `<i class="fa-solid fa-circle-info"></i> cardex has no tag named ${unknownTags.map(t => `<code>${escapeHtml(t)}</code>`).join(', ')}, so it was left out of the search.`
                : '');
        }

        cdxRows = append ? cdxRows.concat(rows) : rows;
        cdxPage = page;
        cdxRowsKey = searchKey(search);
        if (!append) cdxFirstPagePending = false;
        cdxHasMore = hasMore;
        // cards came back but CL's own filters hid them all: Load more still looks further
        if (!append) cdxAllHidden = cdxRows.length === 0 && fetched > 0;
        renderGrid(cdxRows, append);

        if (!append && cdxAllHidden && grid) {
            const by = clientFilterNames(search).join(', ').replace(/, ([^,]*)$/, ' and $1');
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--text-muted);">
                    <i class="fa-solid fa-eye-slash" style="font-size: 2rem; opacity: 0.5;"></i>
                    <p style="margin-top: 12px; font-weight: 600;">Every card cardex sent so far is hidden by ${escapeHtml(by)}</p>
                    <p style="margin-top: 8px; font-size: 0.9em;">${hasMore ? 'Load more looks further down the list.' : 'There are no more cards for this search.'}</p>
                </div>
            `;
        } else if (!append && cdxRows.length === 0 && grid) {
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--text-muted);">
                    <i class="fa-solid fa-ghost" style="font-size: 2rem; opacity: 0.5;"></i>
                    <p style="margin-top: 12px; font-weight: 600;">No matches on cardex</p>
                    <p style="margin-top: 8px; font-size: 0.9em;">Loosen a filter, or check the tag names: cardex writes them lowercase with hyphens (dead-dove).</p>
                </div>
            `;
        }
        debugLog('[cardexBrowse] Loaded', rows.length, 'cards, page', cdxPage);
    } catch (err) {
        if (thisToken !== cdxLoadToken) return;
        console.error('[cardexBrowse] Search error:', err);
        showToast(`cardex search failed: ${err.message}`, 'error');
        if (!append && grid) {
            // the grid no longer shows cdxRows: Load more must not add this search's page 2 to them
            cardexBrowseView.updateLoadMoreVisibility('cdxLoadMore', false, false);
            renderBrowseError(grid, {
                provider: PROVIDER_ID,
                error: err,
                message: `Search failed: ${err.message}`,
                retry: () => loadCharacters(false),
            });
        }
    } finally {
        if (thisToken === cdxLoadToken) {
            cdxIsLoading = false;
            if (loadMoreBtn) {
                loadMoreBtn.disabled = false;
                loadMoreBtn.innerHTML = '<i class="fa-solid fa-plus"></i> Load More';
            }
        }
    }
}

/** Whether cardex named the author's account (source and handle), which is what it filters by. */
const hasAuthorAccount = (row) => !!(row?.authorSource && row.authorHandle);

/** A card's or the preview's creator: that one account (source/handle) on cardex. */
function filterByAuthor(row) {
    if (!hasAuthorAccount(row)) return;
    rememberAuthorNames(view, [row]);
    cdxSearch = normalizeCardexState({ ...cdxSearch, authors: [`${row.authorSource}/${row.authorHandle}`], authorMode: 'any' }).state;
    runSearch();
    showToast(`Showing cards by ${row.author || row.authorHandle}`, 'info');
}

// ========================================
// PREVIEW MODAL
// ========================================

function fillStats(row) {
    document.getElementById('cdxCharPopularity').textContent = row.popularity == null ? '?' : formatNumber(row.popularity);
    document.getElementById('cdxCharTokens').textContent = row.tokens == null ? '?' : formatNumber(row.tokens);
    const date = row.createdAt || row.firstSeen;
    document.getElementById('cdxCharDate').textContent = date ? new Date(date).toLocaleDateString() : '…';
    const tagsEl = document.getElementById('cdxCharTags');
    tagsEl.innerHTML = (row.tags || []).map(t => `<span class="browse-tag">${escapeHtml(t)}</span>`).join('');
}

function fillTextSection(sectionId, bodyId, text, { secure = false, name = '' } = {}) {
    const section = document.getElementById(sectionId);
    const el = document.getElementById(bodyId);
    if (!section || !el) return;
    const value = String(text ?? '').trim();
    section.style.display = value ? 'block' : 'none';
    if (!value) { el.innerHTML = ''; return; }
    if (secure) {
        if (!el.querySelector('iframe')) el.innerHTML = skeletonLines(3);
        deferCall(el, () => renderCreatorNotesSecure(value, name, el));
    } else {
        el.textContent = value;
    }
}

function fillDetail(detail) {
    fillStats(detail);
    // a preview opened from the library knows the creator only once the card page names the account
    if (hasAuthorAccount(detail)) {
        const creator = document.getElementById('cdxCharCreator');
        creator?.classList.remove('cdx-creator-off');
        const src = document.getElementById('cdxCharCreatorSource');
        if (src && !src.textContent) src.textContent = ` on ${sourceLabel(detail.authorSource)}`;
    }
    fillTextSection('cdxCharNotesSection', 'cdxCharNotes', detail.creatorNotes || detail.tagline, { secure: true, name: detail.name || 'Unnamed' });
    fillTextSection('cdxCharDescSection', 'cdxCharDesc', detail.description);
    fillTextSection('cdxCharGreetingSection', 'cdxCharGreeting', detail.firstMes);

    const homes = document.getElementById('cdxCharOrigins');
    if (homes) {
        homes.innerHTML = detail.origins.map(o => o.url
            ? `<a class="browse-tag cdx-origin${o.removed ? ' cdx-origin-removed' : ''}" href="${escapeHtml(o.url)}" target="_blank" rel="noopener noreferrer" title="${o.removed ? 'Removed from this site' : 'Open on this site'}"><i class="fa-solid fa-arrow-up-right-from-square"></i> ${escapeHtml(o.label)}${o.removed ? ' (removed)' : ''}</a>`
            : `<span class="browse-tag cdx-origin">${escapeHtml(o.label)}</span>`).join('') || '<span class="cdx-hint">No other sites recorded</span>';
    }
    const versions = document.getElementById('cdxCharVersions');
    if (versions) {
        versions.textContent = detail.versions.length > 1
            ? `cardex holds ${detail.versions.length} versions of this card; after importing, its version history lists them.`
            : '';
    }
    const charxNote = document.getElementById('cdxCharCharxNote');
    if (charxNote) charxNote.classList.toggle('hidden', !(detail.fileKind === 'charx' && detail.assetCount > 0));
}

// The kind cardex gives the card in the preview: its full detail once read, else the grid row's
const kindOf = (row) => (cdxDetail && cdxDetail.slug === row?.slug ? cdxDetail.kind : row?.kind) || 'character';

function stampImportButton(row) {
    const importBtn = document.getElementById('cdxImportBtn');
    if (!importBtn) return;
    const inLibrary = isCharInLocalLibrary(row);
    const possible = !inLibrary && isCharPossibleMatchObj(row);
    importBtn.classList.remove('primary', 'secondary', 'warning');
    importBtn.title = 'Download to SillyTavern';
    if (kindOf(row) === 'lorebook') {
        // a tap says why rather than doing nothing (a disabled button is a dead zone on a phone)
        importBtn.innerHTML = '<i class="fa-solid fa-book"></i> Lorebook: can\'t import';
        importBtn.title = CARDEX_LOREBOOK_REFUSAL;
        importBtn.classList.add('secondary');
    } else if (inLibrary) {
        importBtn.innerHTML = '<i class="fa-solid fa-check"></i> In Library';
        importBtn.classList.add('secondary');
    } else if (possible) {
        importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import (Possible Match)';
        importBtn.classList.add('warning');
    } else {
        importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import';
        importBtn.classList.add('primary');
    }
    importBtn.disabled = false;
}

/** Open the preview for a grid row, or for a linked character's detail. */
function openPreviewModal(row) {
    cardexBrowseView.offerSaveInPreview(row);
    if (!row?.slug) return;
    cdxSelected = row;
    cdxDetail = row.jsonUrl ? row : null;
    const modal = document.getElementById('cdxCharModal');
    if (!modal) return;
    CoreAPI.resetBrowseSectionCollapseState(modal);

    const name = row.name || 'Unnamed';
    const avatarImg = document.getElementById('cdxCharAvatar');
    avatarImg.src = row.image || row.thumb || '/img/ai4.png';
    avatarImg.onerror = () => { avatarImg.src = '/img/ai4.png'; };
    BrowseView.adjustPortraitPosition(avatarImg);
    document.getElementById('cdxCharName').textContent = name;
    const creator = document.getElementById('cdxCharCreator');
    creator.textContent = row.author || 'Unknown';
    creator.classList.toggle('cdx-creator-off', !(row.authorSource && row.authorHandle));
    document.getElementById('cdxCharCreatorSource').textContent = row.authorSource ? ` on ${sourceLabel(row.authorSource)}` : '';
    document.getElementById('cdxOpenInBrowserBtn').href = cardexCardPageUrl(row.slug);
    fillStats(row);
    for (const id of ['cdxCharNotesSection', 'cdxCharDescSection', 'cdxCharGreetingSection']) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }
    const origins = document.getElementById('cdxCharOrigins');
    if (origins) origins.innerHTML = skeletonLines(1);
    document.getElementById('cdxCharVersions').textContent = '';
    document.getElementById('cdxCharCharxNote').classList.add('hidden');
    stampImportButton(row);

    modal.classList.remove('hidden');
    const body = modal.querySelector('.browse-char-body');
    if (body) body.scrollTop = 0;

    if (cdxDetail) {
        fillDetail(cdxDetail);
        cdxDetailPromise = null;
        return;
    }
    const token = ++cdxDetailToken;
    cdxDetailPromise = fetchCardexCard(row.slug).then(detail => {
        if (token !== cdxDetailToken || cdxSelected !== row || !detail) return;
        cdxDetail = detail;
        fillDetail(detail);
        // the full card may say lorebook where the row did not (or the other way round)
        if (detail.kind !== row.kind && !document.getElementById('cdxImportBtn')?.disabled) stampImportButton(row);
    }).catch(err => {
        if (token !== cdxDetailToken) return;
        const o = document.getElementById('cdxCharOrigins');
        if (o) o.textContent = `Could not read the full card: ${err.message}`;
    });
}

function cleanupModal() {
    BrowseView.closeAvatarViewer();
    const notes = document.getElementById('cdxCharNotes');
    if (notes) cleanupCreatorNotesContainer(notes);
    for (const id of ['cdxCharTags', 'cdxCharOrigins', 'cdxCharDesc', 'cdxCharGreeting']) {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    }
}

function closePreviewModal() {
    cdxDetailToken++;
    cdxDetailPromise = null;
    cleanupModal();
    document.getElementById('cdxCharModal')?.classList.add('hidden');
    cdxSelected = null;
    cdxDetail = null;
}

// ========================================
// IMPORT
// ========================================

async function importCharacter(row) {
    if (!row?.slug) return;
    const importBtn = document.getElementById('cdxImportBtn');
    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking...';
    }

    let inheritedGalleryId = null;
    let prepared = null;
    let replaceGuard = null;   // puts the old card back if the new one is never written
    try {
        const provider = CoreAPI.getProvider(PROVIDER_ID);
        if (!provider?.importCharacter) throw new Error('cardex provider not available');

        // The preview's detail fetch carries the download links; wait for it
        if (cdxDetailPromise) {
            try { await cdxDetailPromise; } catch { /* the import fetches it itself */ }
        }
        const data = cdxDetail && cdxDetail.slug === row.slug ? cdxDetail : row;
        const charName = data.name || row.name || '';
        const charCreator = data.author || row.author || '';
        const onProgress = (msg) => { if (importBtn) importBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(msg)}...`; };

        // A lorebook is not imported: say so before the duplicate check can offer to replace anything
        if (kindOf(row) === 'lorebook') {
            showToast(CARDEX_LOREBOOK_REFUSAL, 'info', 5000);
            stampImportButton(row);
            return;
        }

        // === PRE-IMPORT DUPLICATE CHECK ===
        const duplicateMatches = await checkCharacterForDuplicatesAsync({
            name: charName,
            creator: charCreator,
            fullPath: row.slug,
            description: data.description || '',
            first_mes: data.firstMes || '',
            scenario: '',
        });
        if (duplicateMatches && duplicateMatches.length > 0) {
            if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-exclamation-triangle"></i> Duplicate found...';
            const result = await showPreImportDuplicateWarning({
                name: charName,
                creator: charCreator,
                fullPath: row.slug,
                avatarUrl: row.thumb || row.image || '/img/ai4.png',
            }, duplicateMatches);

            if (result.choice === 'skip') {
                showToast('Import cancelled', 'info');
                stampImportButton(row);
                return;
            }
            if (result.choice === 'replace') {
                // The new card first: a lorebook, a failed download or a dropped network leaves the
                // old character where it is
                prepared = await provider.prepareImport(row.slug, data, { onProgress });
                const toReplace = duplicateMatches[0].char;
                inheritedGalleryId = getCharacterGalleryId(toReplace);
                if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Replacing...';
                replaceGuard = await CoreAPI.deleteCharacterForReplace(toReplace);
                if (!replaceGuard.deleted) console.warn('[cardexBrowse] Could not delete the existing character, importing anyway');
            }
        }
        // === END DUPLICATE CHECK ===

        if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Importing...';
        const result = await provider.importCharacter(row.slug, data, { inheritedGalleryId, prepared, onProgress });
        if (!result.success) throw new Error(result.error || 'Import failed');
        replaceGuard = null;   // the new card is written: nothing to put back

        const mediaUrls = result.embeddedMediaUrls || [];
        const showSummary = mediaUrls.length > 0 && getSetting('importMediaAction') !== 'none';
        await finishBrowseImport({
            view,
            summaryArgs: {
                mediaCharacters: [{
                    characterName: result.characterName,
                    name: result.characterName,
                    fileName: result.fileName,
                    avatar: result.fileName,
                    galleryId: result.galleryId,
                    mediaUrls,
                    galleryPageUrls: [],
                    cardData: result.cardData,
                }],
            },
            showSummary,
            closePreview: closePreviewModal,
            importBtn,
            characterName: result.characterName,
            avatarFileName: result.fileName,
            markImported: () => markCardAsImported(row.slug),
        });
    } catch (err) {
        console.error('[cardexBrowse] Import failed:', err);
        // a Replace whose new card was never written puts the old one back
        const back = await replaceGuard?.restore();
        showToast(back ? `Import failed: ${err.message}. The character it was replacing was put back as it was.` : `Import failed: ${err.message}`, 'error');
        stampImportButton(row);
    }
}

function markCardAsImported(slug) {
    const card = document.getElementById('cdxGrid')?.querySelector(`[data-cdx-slug="${CSS.escape(String(slug))}"]`);
    if (!card) return;
    card.classList.add('in-library');
    card.classList.remove('possible-library');
    let badgesEl = card.querySelector('.browse-feature-badges');
    if (!badgesEl) {
        card.querySelector('.browse-card-image')?.insertAdjacentHTML('beforeend', '<div class="browse-feature-badges"></div>');
        badgesEl = card.querySelector('.browse-feature-badges');
    }
    if (badgesEl) {
        badgesEl.querySelector('.possible-library')?.remove();
        if (!badgesEl.querySelector('.in-library')) {
            badgesEl.insertAdjacentHTML('afterbegin', '<span class="browse-feature-badge in-library" title="In Your Library"><i class="fa-solid fa-check"></i></span>');
        }
    }
}

// ========================================
// EVENT WIRING
// ========================================

let delegatesInitialized = false;
let modalEventsAttached = false;

function initCardexView() {
    if (delegatesInitialized) return;
    delegatesInitialized = true;
    if (!cdxSessionStarted) {
        cdxSessionStarted = true;
        cdxSearch = startingSearch();
    }
    syncToolbar();

    document.getElementById('cdxGrid')?.addEventListener('click', (e) => {
        const authorLink = e.target.closest('.browse-card-creator-link');
        if (authorLink) {
            const row = cdxRows.find(r => r.slug === authorLink.closest('.browse-card')?.dataset.cdxSlug);
            // an author cardex gave no account (handle) for cannot be listed: the tap opens the card
            if (row && hasAuthorAccount(row)) {
                e.stopPropagation();
                filterByAuthor(row);
                return;
            }
        }
        const card = e.target.closest('.browse-card');
        if (!card) return;
        const row = cdxRows.find(r => r.slug === card.dataset.cdxSlug);
        if (row) openPreviewModal(row);
    });

    on('cdxSearchInput', 'keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); runTypedSearch(); }
    });
    on('cdxSearchInput', 'input', (e) => {
        document.getElementById('cdxClearSearchBtn')?.classList.toggle('hidden', !e.target.value.trim());
    });
    on('cdxSearchBtn', 'click', () => runTypedSearch());
    on('cdxClearSearchBtn', 'click', () => {
        const input = document.getElementById('cdxSearchInput');
        if (input) input.value = '';
        runTypedSearch();
    });
    on('cdxLoadMoreBtn', 'click', () => cardexBrowseView.loadMore());
    on('cdxRefreshBtn', 'click', () => {
        forgetCardexCount(view, cdxSearch);
        loadCharacters(false);
        refreshResultLine();
    });
    on('cdxFiltersBtn', 'click', (e) => {
        e.stopPropagation();
        CoreAPI.closeAllTopbarDropdowns?.();
        cardexBrowseView.openFilterSheet();
    });

    if (!modalEventsAttached) {
        modalEventsAttached = true;
        on('cdxCharClose', 'click', () => closePreviewModal());
        const avatar = document.getElementById('cdxCharAvatar');
        avatar?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!avatar.src || avatar.src.endsWith('/img/ai4.png')) return;
            BrowseView.openAvatarViewer(avatar.src);
        });
        on('cdxImportBtn', 'click', () => {
            if (cdxSelected) importCharacter(cdxSelected);
        });
        on('cdxCharCreator', 'click', (e) => {
            e.preventDefault();
            // the card page names the account when the row (from the library) did not
            const row = !hasAuthorAccount(cdxSelected) && hasAuthorAccount(cdxDetail)
                ? { ...cdxSelected, author: cdxSelected?.author || cdxDetail.author, authorSource: cdxDetail.authorSource, authorHandle: cdxDetail.authorHandle }
                : cdxSelected;
            if (!row) return;
            if (!hasAuthorAccount(row)) {
                showToast(`cardex gives no account for ${row.author || 'this author'}, so their other cards can't be listed here`, 'info');
                return;
            }
            closePreviewModal();
            filterByAuthor(row);
        });
        const overlay = document.getElementById('cdxCharModal');
        overlay?.addEventListener('click', (e) => {
            if (e.target === overlay) closePreviewModal();
        });
        // as every source's preview: CL's Back button, Escape and the phone's "Leave site?" safety
        // net find open layers through this registry
        window.registerOverlay?.({ id: 'cdxCharModal', tier: 7, close: () => closePreviewModal() });
    }
}

// ========================================
// MARKUP
// ========================================

function modalSection(id, icon, label, bodyClass = 'scrolling-text') {
    return `
                <div class="browse-char-section" id="${id}Section" style="display: none;">
                    <h3 class="browse-section-title" data-section="${id}" data-label="${label}" data-icon="${icon}" title="Click to expand">
                        <i class="${icon}"></i> ${label}
                    </h3>
                    <div id="${id}" class="${bodyClass}"></div>
                </div>`;
}

// ========================================
// THE VIEW
// ========================================

class CardexBrowseView extends BrowseView {
    constructor(provider) {
        super(provider);
        view = this;
    }

    _extractProviderIds(char, idSet) {
        const ns = char.data?.extensions?.[PROVIDER_ID];
        if (ns?.id) idSet.add(String(ns.id));
    }

    get previewModalId() { return 'cdxCharModal'; }

    get savedCardAttr() { return 'cdxSlug'; }
    savedPreviewFor(card) {
        const key = card.dataset.cdxSlug;
        return key ? cdxRows.find(r => r.slug === key) || null : null;
    }
    savedKeyOf(hit) { return hit ? hit.slug : null; }
    savedInLibrary(hit) { return !!hit && isCharInLocalLibrary(hit); }

    getSettingsConfig() {
        return { browseSortOptions: CARDEX_SORTS.map(s => ({ value: s.value, label: s.label })), followingSortOptions: [], viewModes: [] };
    }

    closePreview() { closePreviewModal(); }

    get mobileFilterIds() {
        // Sort and filters are on the filter sheet; Refresh is pressed by the sheet's result line.
        return { sort: null, tags: 'cdxFiltersBtn', filters: null, nsfw: null, refresh: 'cdxRefreshBtn' };
    }

    renderFilterBar() {
        // Search, sort and every filter are on the sheet; the toolbar keeps the ways in and out.
        return `
            <div class="browse-more-filters">
                <button id="cdxFiltersBtn" class="glass-btn" title="Search, sort and filters">
                    <i class="fa-solid fa-sliders"></i> <span id="cdxFiltersBtnLabel">Filters</span>
                </button>
            </div>

            <a id="cdxOpenSearchOnSite" class="glass-btn icon-only" href="https://cardex.zip/search" target="_blank" rel="noopener" title="Open this search on cardex.zip">
                <i class="fa-solid fa-arrow-up-right-from-square"></i>
            </a>

            <button id="cdxRefreshBtn" class="glass-btn icon-only" title="Refresh">
                <i class="fa-solid fa-sync"></i>
            </button>
        `;
    }

    renderView() {
        return `
            <div id="cdxBrowseSection" class="browse-section">
                ${this.renderSheetTopArea()}
                <div class="browse-search-bar">
                    <div class="browse-search-input-wrapper">
                        <i class="fa-solid fa-search"></i>
                        <input type="search" id="cdxSearchInput" placeholder="Search cardex characters..." autocomplete="one-time-code">
                        <button id="cdxClearSearchBtn" class="browse-search-clear hidden" title="Clear search">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                        <button id="cdxSearchBtn" class="browse-search-submit">
                            <i class="fa-solid fa-arrow-right"></i>
                        </button>
                    </div>
                </div>
                <div id="cdxNotice" class="cdx-notice hidden"></div>

                <div id="cdxGrid" class="browse-grid"></div>

                <div class="browse-load-more" id="cdxLoadMore" style="display: none;">
                    <button id="cdxLoadMoreBtn" class="glass-btn">
                        <i class="fa-solid fa-plus"></i> Load More
                    </button>
                </div>
            </div>
        `;
    }

    renderModals() {
        return `
    <div id="cdxCharModal" class="modal-overlay hidden">
        <div class="modal-glass browse-char-modal">
            <div class="modal-header">
                <div class="browse-char-header-info">
                    <img id="cdxCharAvatar" src="/img/ai4.png" alt="" class="browse-char-avatar">
                    <div>
                        <h2 id="cdxCharName">Character Name</h2>
                        <p class="browse-char-meta">by <a id="cdxCharCreator" class="browse-meta-identity" href="#" title="Click to see all cards by this author">Creator</a><span id="cdxCharCreatorSource"></span></p>
                    </div>
                </div>
                <div class="modal-controls">
                    <a id="cdxOpenInBrowserBtn" href="#" target="_blank" rel="noopener" class="action-btn secondary" title="Open on cardex.zip">
                        <i class="fa-solid fa-external-link"></i> Open
                    </a>
                    <button id="cdxImportBtn" class="action-btn primary" title="Download to SillyTavern">
                        <i class="fa-solid fa-download"></i> Import
                    </button>
                    <button class="close-btn" id="cdxCharClose">&times;</button>
                </div>
            </div>
            <div class="browse-char-body">
                <div class="browse-char-meta-grid">
                    <div class="browse-char-stats">
                        <div class="browse-stat"><i class="fa-solid fa-fire"></i> <span id="cdxCharPopularity">0</span> popularity</div>
                        <div class="browse-stat"><i class="fa-solid fa-coins"></i> <span id="cdxCharTokens">0</span> tokens</div>
                        <div class="browse-stat"><i class="fa-solid fa-calendar"></i> <span id="cdxCharDate">…</span></div>
                    </div>
                    <div class="browse-char-tags" id="cdxCharTags"></div>
                </div>
                <div class="cdx-origins-row"><span class="cdx-origins-label">Found on:</span> <span id="cdxCharOrigins"></span></div>
                <p id="cdxCharVersions" class="cdx-hint"></p>
                <p id="cdxCharCharxNote" class="cdx-hint hidden"><i class="fa-solid fa-triangle-exclamation"></i> This is a RisuAI charx with bundled assets. Import brings the card and its picture; get the assets with Open, then download on cardex.</p>
                ${modalSection('cdxCharNotes', 'fa-solid fa-feather-pointed', "Creator's Notes")}
                ${modalSection('cdxCharDesc', 'fa-solid fa-scroll', 'Description', 'scrolling-text cdx-pre')}
                ${modalSection('cdxCharGreeting', 'fa-solid fa-message', 'First Message', 'scrolling-text first-message-preview cdx-pre')}
            </div>
        </div>
    </div>`;
    }

    // ── Lifecycle ───────────────────────────────────────────

    _getImageGridIds() { return ['cdxGrid']; }

    canLoadMore() { return cdxHasMore && !cdxIsLoading; }

    loadMore() {
        if (cdxIsLoading) return;
        // more of another search would land under this one's chips: start this one from page 1
        loadCharacters(!rowsAreStale());
    }

    // -- Filter sheet and saved searches contract --

    get supportsFilterSheet() { return true; }

    getSheetSpec() {
        return cardexSheetSpec(this, { restoreLast: { set: (v) => setSetting(SETTING_RESTORE, !!v) } });
    }

    openFilterSheet(opts) {
        onCardexSheetOpen(this);
        super.openFilterSheet(opts);
    }

    /** The result line's " · from “name”" follows saving, updating, renaming and deleting too. */
    refreshSheetTop() {
        super.refreshSheetTop();
        relabelResultLine();
    }

    // "Come back to my last search" is a setting, not a filter: the sheet shows it as a switch in its
    // working copy only, and it never reaches a saved search.
    _sheetOptions(spec, getSheet) {
        const options = super._sheetOptions(spec, getSheet);
        const withSwitch = (state) => ({ ...state, restoreLast: restoreLastEnabled() });
        const { getState, onReset } = options;
        options.getState = () => withSwitch(getState());
        options.onReset = () => withSwitch(onReset());
        return options;
    }

    _currentState() {
        const { restoreLast, ...state } = super._currentState();
        return state;
    }

    getFilterState() {
        return normalizeCardexState(cdxSearch).state;
    }

    /** @returns {string[]} what an older (v1) or damaged state held that could not be used */
    applyFilterState(raw, { run = false } = {}) {
        const { state, dropped } = normalizeCardexState(raw);
        cdxSearch = state;
        if (run) runSearch();
        else syncToolbar();
        return dropped;
    }

    getFeatureKeys() { return ['hideOwned', 'hidePossible', 'excludeForks']; }

    runSavedSearch(name) {
        const entry = getSearch(savedStore, PROVIDER_ID, name);
        if (!entry) return;
        const dropped = this.applyFilterState(entry.state, { run: true });
        this.rememberFeatures();
        // an older saved search says once per session what it lost
        if (dropped.length && !droppedToldFor.has(name)) {
            droppedToldFor.add(name);
            showToast(`“${name}” was saved by an older version; left out: ${dropped.map(k => FIELD_NAMES[k] || k).join(', ')}`, 'warning', 6000);
        }
    }

    filterByAuthor(row) { filterByAuthor(row); }

    init() {
        migrateCardexPresets(savedStore, this.provider?.id);
        super.init();
        this.buildLocalLibraryLookup();
        initCardexView();
        const grid = document.getElementById('cdxGrid');
        if (grid) this.observeImages(grid);
        // No initial load here: init() runs before applyDefaults(), so activate() issues it.
    }

    getSearchInputId(mode) {
        return mode === 'character' ? 'cdxSearchInput' : null;
    }

    applyDefaults(defaults) {
        // A restored search keeps its own sort; a fresh one takes the default from Settings > Online
        const patch = {};
        if (!cdxRestored && defaults.sort && CARDEX_SORTS.some(s => s.value === defaults.sort)) patch.sort = defaults.sort;
        if (defaults.hideOwned) patch.hideOwned = true;
        if (defaults.hidePossible) patch.hidePossible = true;
        cdxSearch = normalizeCardexState({ ...cdxSearch, ...patch }).state;
        syncToolbar();
    }

    activate(container, options = {}) {
        if (options.domRecreated) {
            cdxSessionStarted = true;
            cdxSearch = startingSearch();
            cdxRows = [];
            cdxPage = 1;
            cdxRowsKey = null;
            cdxFirstPagePending = false;
            cdxHasMore = true;
            cdxIsLoading = false;
            cdxGridRenderedCount = 0;
        }
        const wasInitialized = this._initialized;
        super.activate(container, options);

        if (wasInitialized && this._initialized && !options.domRecreated) {
            delegatesInitialized = true;
            this.buildLocalLibraryLookup();
            this.reconnectImageObserver();
        }
        // The top area is wired once per DOM; this re-wires one rebuilt without domRecreated.
        this._initSheetTop();
        syncToolbar();
        refreshResultLine();

        // A load still on its way lands now that the view is back. Otherwise rows of another search,
        // or a first page cut off by leaving, are replaced by page 1 of the search in force; rows
        // that are the search in force are repainted when an aborted load left skeletons instead.
        if (cdxIsLoading) return;
        const grid = document.getElementById('cdxGrid');
        const painted = !!grid?.querySelector('.browse-card');
        if (cdxRows.length === 0 || rowsAreStale()) {
            loadCharacters(false);
        } else if (!painted) {
            cdxGridRenderedCount = 0;
            renderGrid(cdxRows, false);
        }
    }

    // ── Library Lookup (BrowseView contract) ────────────────

    refreshInLibraryBadges() {
        super.refreshInLibraryBadges(card => {
            const slug = card.dataset.cdxSlug;
            const name = card.querySelector('.browse-card-name')?.textContent || '';
            const author = card.querySelector('.browse-card-creator-link')?.textContent || '';
            return isCharInLocalLibrary({ slug, name, author });
        });
    }

    deactivate() {
        cdxDetailToken++;
        delegatesInitialized = false;
        super.deactivate();
        this.disconnectImageObserver();
    }
}

const cardexBrowseView = new CardexBrowseView(null);

// Exposed for library.js "View on provider" (a linked character's preview)
window.openCardexCharPreview = function (row) {
    openPreviewModal(row);
};

export default cardexBrowseView;
