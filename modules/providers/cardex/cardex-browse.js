// CardexBrowseView - cardex.zip browse/search UI for the Online tab
//
// cardex's own search model: all-of / any-of / exclude tags, only-from / never-from sites, token
// range, NSFW include/exclude/only, kind, creator, hide forks, ten sorts. Saved presets and the
// last search live in CL's settings (ST extension settings), so they follow the ST account.

import { BrowseView } from '../browse-view.js';
import CoreAPI from '../../core-api.js';
import { IMG_PLACEHOLDER, formatNumber, skeletonLines, deferCall, finishBrowseImport, renderBrowseError } from '../provider-utils.js';
import {
    CARDEX_SORTS, CARDEX_SOURCES, CARDEX_KINDS, CARDEX_NSFW, CARDEX_PAGE_SIZE,
    emptyCardexSearch, normalizeCardexSearch, countCardexFilters, parseTagList, parseTagGroups,
    tagListText, tagGroupsText, searchCardex, fetchCardexCard, cardexCardPageUrl, cardexSearchPageUrl,
} from './cardex-api.js';

const PROVIDER_ID = 'cardexzip';
const SETTING_PRESETS = 'cardexPresets';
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

// ========================================
// STATE
// ========================================

let cdxSearch = emptyCardexSearch();
let cdxRows = [];
let cdxPage = 1;
let cdxHasMore = true;
let cdxIsLoading = false;
let cdxLoadToken = 0;
let cdxGridRenderedCount = 0;
let cdxSelected = null;     // the row the preview shows
let cdxDetail = null;       // its full card, once read
let cdxDetailToken = 0;
let cdxDetailPromise = null;
let cdxHideOwned = false;
let cdxHidePossible = false;
let cdxRestored = false;    // this session started from the last search, so the default sort stays out of it
let cdxSessionStarted = false;

let view; // module-scoped BrowseView instance reference (set once in constructor)

// ========================================
// PRESETS AND THE LAST SEARCH
// ========================================

function readPresets() {
    const raw = getSetting(SETTING_PRESETS);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
}

function restoreLastEnabled() {
    return getSetting(SETTING_RESTORE) !== false;
}

function rememberLast() {
    setSetting(SETTING_LAST, normalizeCardexSearch(cdxSearch));
}

function startingSearch() {
    const last = restoreLastEnabled() ? getSetting(SETTING_LAST) : null;
    cdxRestored = !!(last && typeof last === 'object');
    return cdxRestored ? normalizeCardexSearch(last) : emptyCardexSearch();
}

function renderPresetList() {
    const list = document.getElementById('cdxPresetList');
    if (!list) return;
    const names = Object.keys(readPresets()).sort((a, b) => a.localeCompare(b));
    list.innerHTML = names.length
        ? names.map(n => `
            <div class="cdx-preset-row">
                <button type="button" class="cdx-preset-load" data-preset="${escapeHtml(n)}" title="Run this search">
                    <i class="fa-solid fa-play"></i> ${escapeHtml(n)}
                </button>
                <button type="button" class="cdx-preset-delete" data-preset="${escapeHtml(n)}" title="Delete this preset">
                    <i class="fa-solid fa-trash"></i>
                </button>
            </div>`).join('')
        : '<div class="cdx-preset-empty">No presets yet. Set up a search, name it below and save it.</div>';
}

function savePreset() {
    const input = document.getElementById('cdxPresetName');
    const name = String(input?.value ?? '').trim().slice(0, 60);
    if (!name) {
        showToast('Name the preset first', 'warning');
        input?.focus();
        return;
    }
    // What is typed in the panel counts, applied or not
    readFormIntoSearch();
    const presets = readPresets();
    const replacing = Object.prototype.hasOwnProperty.call(presets, name);
    presets[name] = normalizeCardexSearch(cdxSearch);
    setSetting(SETTING_PRESETS, presets);
    if (input) input.value = '';
    renderPresetList();
    showToast(`${replacing ? 'Updated' : 'Saved'} preset "${name}"`, 'success');
}

function loadPreset(name) {
    const preset = readPresets()[name];
    if (!preset) return;
    cdxSearch = normalizeCardexSearch(preset);
    writeSearchIntoForm();
    document.getElementById('cdxPresetsDropdown')?.classList.add('hidden');
    runSearch();
}

function deletePreset(name) {
    const presets = readPresets();
    if (!Object.prototype.hasOwnProperty.call(presets, name)) return;
    delete presets[name];
    setSetting(SETTING_PRESETS, presets);
    renderPresetList();
    showToast(`Deleted preset "${name}"`, 'info');
}

// ========================================
// THE FILTER FORM <-> cdxSearch
// ========================================

const val = (id) => document.getElementById(id)?.value ?? '';

function checkedSources(containerId) {
    return [...document.querySelectorAll(`#${containerId} input[type="checkbox"]:checked`)].map(el => el.value);
}

function readFormIntoSearch() {
    cdxSearch = normalizeCardexSearch({
        q: val('cdxSearchInput').trim(),
        sort: val('cdxSortSelect') || cdxSearch.sort,
        tags: parseTagList(val('cdxTagsAll')),
        anyTags: parseTagGroups(val('cdxTagsAny')),
        notTags: parseTagList(val('cdxTagsNot')),
        source: checkedSources('cdxSourceList'),
        notSource: checkedSources('cdxNotSourceList'),
        nsfw: val('cdxNsfwSelect'),
        kind: val('cdxKindSelect'),
        minTokens: val('cdxMinTokens'),
        maxTokens: val('cdxMaxTokens'),
        excludeForks: !!document.getElementById('cdxExcludeForks')?.checked,
        author: val('cdxAuthor'),
    });
}

function setVal(id, value) {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = value;
    el._customSelect?.refresh?.();
}

function writeSearchIntoForm() {
    const s = cdxSearch;
    setVal('cdxSearchInput', s.q);
    document.getElementById('cdxClearSearchBtn')?.classList.toggle('hidden', !s.q);
    setVal('cdxSortSelect', s.sort);
    setVal('cdxTagsAll', tagListText(s.tags));
    setVal('cdxTagsAny', tagGroupsText(s.anyTags));
    setVal('cdxTagsNot', tagListText(s.notTags));
    setVal('cdxNsfwSelect', s.nsfw);
    setVal('cdxKindSelect', s.kind);
    setVal('cdxMinTokens', s.minTokens ?? '');
    setVal('cdxMaxTokens', s.maxTokens ?? '');
    setVal('cdxAuthor', s.author);
    const forks = document.getElementById('cdxExcludeForks');
    if (forks) forks.checked = s.excludeForks;
    for (const [listId, chosen] of [['cdxSourceList', s.source], ['cdxNotSourceList', s.notSource]]) {
        document.querySelectorAll(`#${listId} input[type="checkbox"]`).forEach(el => { el.checked = chosen.includes(el.value); });
    }
    updateFiltersButton();
    updateOpenOnSiteLink();
}

function updateFiltersButton() {
    const label = document.getElementById('cdxFiltersBtnLabel');
    if (!label) return;
    const count = countCardexFilters(cdxSearch) + (cdxHideOwned ? 1 : 0) + (cdxHidePossible ? 1 : 0);
    label.textContent = count > 0 ? `Filters (${count})` : 'Filters';
}

function updateOpenOnSiteLink() {
    const a = document.getElementById('cdxOpenSearchOnSite');
    if (a) a.href = cardexSearchPageUrl(cdxSearch);
}

function runSearch() {
    readFormIntoSearch();
    writeSearchIntoForm();
    rememberLast();
    cdxPage = 1;
    loadCharacters(false);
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
                ${row.author ? `<span class="browse-card-creator-link" data-author="${escapeHtml(row.author)}" title="Show more by ${escapeHtml(row.author)}">${escapeHtml(row.author)}</span>` : ''}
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
    cardexBrowseView.updateLoadMoreVisibility('cdxLoadMore', cdxHasMore, cdxRows.length > 0);
}

// Settings > Online exclude tags and the Library checkboxes, on the client
function passesClientFilters(rows) {
    const exclude = (getProviderExcludeTags(PROVIDER_ID) || []).map(t => String(t).toLowerCase());
    return rows.filter(r => {
        if (exclude.length && r.tags.some(t => exclude.includes(t.toLowerCase()))) return false;
        if (cdxHideOwned && isCharInLocalLibrary(r)) return false;
        if (cdxHidePossible && isCharPossibleMatchObj(r)) return false;
        return true;
    });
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

async function loadCharacters(append = false) {
    if (append && cdxIsLoading) return;
    const thisToken = ++cdxLoadToken;
    cdxIsLoading = true;

    const grid = document.getElementById('cdxGrid');
    const loadMoreBtn = document.getElementById('cdxLoadMoreBtn');
    if (!append && grid) renderSkeletonGrid(grid);
    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
    }

    try {
        let { rows, hasMore, unknownTags } = await searchCardex(cdxSearch, cdxPage);
        if (thisToken !== cdxLoadToken || !delegatesInitialized) return;

        const filtering = cdxHideOwned || cdxHidePossible || (getProviderExcludeTags(PROVIDER_ID) || []).length > 0;
        rows = passesClientFilters(rows);

        // A page the client filters thinned is topped up from the next ones, two at most
        let autoFetches = 0;
        while (filtering && hasMore && rows.length < CARDEX_PAGE_SIZE && autoFetches < 2 && delegatesInitialized) {
            autoFetches++;
            cdxPage++;
            const more = await searchCardex(cdxSearch, cdxPage).catch(() => null);
            if (thisToken !== cdxLoadToken || !delegatesInitialized) return;
            if (!more) { cdxPage--; break; }
            rows = rows.concat(passesClientFilters(more.rows));
            hasMore = more.hasMore;
        }

        if (!append) {
            showNotice(unknownTags.length
                ? `<i class="fa-solid fa-circle-info"></i> cardex has no tag named ${unknownTags.map(t => `<code>${escapeHtml(t)}</code>`).join(', ')}, so it was left out of the search.`
                : '');
        }

        if (append) {
            const seen = new Set(cdxRows.map(r => r.slug));
            cdxRows = cdxRows.concat(rows.filter(r => !seen.has(r.slug)));
        } else {
            cdxRows = rows;
        }
        cdxHasMore = hasMore;
        renderGrid(cdxRows, append);

        if (!append && cdxRows.length === 0 && grid) {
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
        if (append) cdxPage--;
        showToast(`cardex search failed: ${err.message}`, 'error');
        if (!append && grid) {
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

function filterByAuthor(author) {
    setVal('cdxAuthor', author);
    runSearch();
    showToast(`Showing cards by ${author}`, 'info');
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

function stampImportButton(row) {
    const importBtn = document.getElementById('cdxImportBtn');
    if (!importBtn) return;
    const inLibrary = isCharInLocalLibrary(row);
    const possible = !inLibrary && isCharPossibleMatchObj(row);
    importBtn.classList.remove('primary', 'secondary', 'warning');
    if (inLibrary) {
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
    document.getElementById('cdxCharCreator').textContent = row.author || 'Unknown';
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
                const toReplace = duplicateMatches[0].char;
                inheritedGalleryId = getCharacterGalleryId(toReplace);
                if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Replacing...';
                const deleted = await deleteCharacter(toReplace, false);
                if (!deleted) console.warn('[cardexBrowse] Could not delete the existing character, importing anyway');
            }
        }
        // === END DUPLICATE CHECK ===

        if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Importing...';
        const result = await provider.importCharacter(row.slug, data, {
            inheritedGalleryId,
            onProgress: (msg) => { if (importBtn) importBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(msg)}...`; },
        });
        if (!result.success) throw new Error(result.error || 'Import failed');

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
        showToast(`Import failed: ${err.message}`, 'error');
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

function toggleDropdown(id, e) {
    e.stopPropagation();
    CoreAPI.closeAllTopbarDropdowns();
    for (const other of ['cdxFiltersDropdown', 'cdxPresetsDropdown']) {
        if (other !== id) document.getElementById(other)?.classList.add('hidden');
    }
    document.getElementById(id)?.classList.toggle('hidden');
}

function initCardexView() {
    if (delegatesInitialized) return;
    delegatesInitialized = true;
    if (!cdxSessionStarted) {
        cdxSessionStarted = true;
        cdxSearch = startingSearch();
    }

    const sortEl = document.getElementById('cdxSortSelect');
    if (sortEl) CoreAPI.initCustomSelect?.(sortEl);
    writeSearchIntoForm();
    renderPresetList();

    document.getElementById('cdxGrid')?.addEventListener('click', (e) => {
        const authorLink = e.target.closest('.browse-card-creator-link');
        if (authorLink) {
            e.stopPropagation();
            if (authorLink.dataset.author) filterByAuthor(authorLink.dataset.author);
            return;
        }
        const card = e.target.closest('.browse-card');
        if (!card) return;
        const row = cdxRows.find(r => r.slug === card.dataset.cdxSlug);
        if (row) openPreviewModal(row);
    });

    on('cdxSearchInput', 'keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); runSearch(); }
    });
    on('cdxSearchInput', 'input', (e) => {
        document.getElementById('cdxClearSearchBtn')?.classList.toggle('hidden', !e.target.value.trim());
    });
    on('cdxSearchBtn', 'click', () => runSearch());
    on('cdxClearSearchBtn', 'click', () => {
        setVal('cdxSearchInput', '');
        runSearch();
    });
    on('cdxSortSelect', 'change', () => runSearch());
    on('cdxLoadMoreBtn', 'click', () => cardexBrowseView.loadMore());
    on('cdxRefreshBtn', 'click', () => {
        cdxPage = 1;
        loadCharacters(false);
    });

    // The filters panel: Enter in a text or number field applies it
    on('cdxFiltersBtn', 'click', (e) => toggleDropdown('cdxFiltersDropdown', e));
    const filters = document.getElementById('cdxFiltersDropdown');
    filters?.addEventListener('click', (e) => e.stopPropagation());
    filters?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.matches('input[type="text"], input[type="number"]')) {
            e.preventDefault();
            runSearch();
        }
    });
    on('cdxApplyFilters', 'click', () => {
        runSearch();
        filters?.classList.add('hidden');
    });
    on('cdxClearFilters', 'click', () => {
        const q = val('cdxSearchInput').trim();
        cdxSearch = { ...emptyCardexSearch(), q, sort: cdxSearch.sort };
        writeSearchIntoForm();
        runSearch();
    });
    on('cdxFilterHideOwned', 'change', (e) => {
        cdxHideOwned = !!e.target.checked;
        updateFiltersButton();
        cdxPage = 1;
        loadCharacters(false);
    });
    on('cdxFilterHidePossible', 'change', (e) => {
        cdxHidePossible = !!e.target.checked;
        updateFiltersButton();
        cdxPage = 1;
        loadCharacters(false);
    });

    on('cdxPresetsBtn', 'click', (e) => {
        renderPresetList();
        const restore = document.getElementById('cdxRestoreLast');
        if (restore) restore.checked = restoreLastEnabled();
        toggleDropdown('cdxPresetsDropdown', e);
    });
    const presets = document.getElementById('cdxPresetsDropdown');
    presets?.addEventListener('click', (e) => {
        e.stopPropagation();
        const load = e.target.closest('.cdx-preset-load');
        if (load) return loadPreset(load.dataset.preset);
        const del = e.target.closest('.cdx-preset-delete');
        if (del) return deletePreset(del.dataset.preset);
    });
    on('cdxPresetSave', 'click', () => savePreset());
    on('cdxPresetName', 'keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); savePreset(); }
    });
    on('cdxRestoreLast', 'change', (e) => setSetting(SETTING_RESTORE, !!e.target.checked));

    cardexBrowseView._registerDropdownDismiss([
        { dropdownId: 'cdxFiltersDropdown', buttonId: 'cdxFiltersBtn' },
        { dropdownId: 'cdxPresetsDropdown', buttonId: 'cdxPresetsBtn' },
    ]);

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
        const overlay = document.getElementById('cdxCharModal');
        overlay?.addEventListener('click', (e) => {
            if (e.target === overlay) closePreviewModal();
        });
    }
}

// ========================================
// MARKUP
// ========================================

function sourceChecklist(id) {
    return `<div id="${id}" class="cdx-source-list">${CARDEX_SOURCES.map(s =>
        `<label class="filter-checkbox"><input type="checkbox" value="${s.value}"> ${escapeHtml(s.label)}</label>`).join('')}</div>`;
}

function options(list) {
    return list.map(o => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
}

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

    getSettingsConfig() {
        return { browseSortOptions: CARDEX_SORTS.map(s => ({ value: s.value, label: s.label })), followingSortOptions: [], viewModes: [] };
    }

    closePreview() { closePreviewModal(); }

    get mobileFilterIds() {
        // The mobile sheet's chips are fixed: "Tags" opens the filters panel (the tag boxes live
        // there) and "Features" opens the presets
        return { sort: 'cdxSortSelect', tags: 'cdxFiltersBtn', filters: 'cdxPresetsBtn', nsfw: null, refresh: 'cdxRefreshBtn' };
    }

    renderFilterBar() {
        return `
            <div class="browse-sort-container">
                <select id="cdxSortSelect" class="glass-select" title="Sort order">${options(CARDEX_SORTS)}</select>
            </div>

            <div class="browse-more-filters" style="position: relative;">
                <button id="cdxFiltersBtn" class="glass-btn" title="Tags, sites, tokens and more">
                    <i class="fa-solid fa-sliders"></i> <span id="cdxFiltersBtnLabel">Filters</span>
                </button>
                <div id="cdxFiltersDropdown" class="dropdown-menu browse-features-dropdown cdx-filters hidden">
                    <div class="dropdown-section-title"><i class="fa-solid fa-tags"></i> Tags</div>
                    <label class="cdx-field"><span>Must have all of</span>
                        <input type="text" id="cdxTagsAll" class="glass-input-small" placeholder="female, oc" autocomplete="off"></label>
                    <label class="cdx-field"><span>At least one from each group</span>
                        <input type="text" id="cdxTagsAny" class="glass-input-small" placeholder="knight|soldier, elf|fairy" autocomplete="off"></label>
                    <label class="cdx-field"><span>Must have none of</span>
                        <input type="text" id="cdxTagsNot" class="glass-input-small" placeholder="ntr, dead-dove" autocomplete="off"></label>
                    <div class="cdx-hint">Commas separate tags. In the middle box, <code>|</code> means "or" inside a group: <code>knight|soldier, elf|fairy</code> is (knight or soldier) and (elf or fairy).</div>

                    <hr style="margin: 8px 0; border-color: var(--glass-border);">
                    <div class="dropdown-section-title"><i class="fa-solid fa-filter"></i> Content</div>
                    <div class="browse-advanced-option"><label><i class="fa-solid fa-shield-halved"></i> NSFW</label>
                        <select id="cdxNsfwSelect" class="glass-select">${options(CARDEX_NSFW)}</select></div>
                    <div class="browse-advanced-option"><label><i class="fa-solid fa-shapes"></i> Kind</label>
                        <select id="cdxKindSelect" class="glass-select">${options(CARDEX_KINDS)}</select></div>
                    <div class="browse-advanced-option"><label><i class="fa-solid fa-coins"></i> Min Tokens</label>
                        <input type="number" id="cdxMinTokens" class="glass-input-small" min="0" step="100" placeholder="300"></div>
                    <div class="browse-advanced-option"><label><i class="fa-solid fa-coins"></i> Max Tokens</label>
                        <input type="number" id="cdxMaxTokens" class="glass-input-small" min="0" step="100" placeholder="any"></div>
                    <div class="browse-advanced-option"><label><i class="fa-solid fa-user-pen"></i> Creator</label>
                        <input type="text" id="cdxAuthor" class="glass-input-small" placeholder="exact name" autocomplete="off"></div>
                    <label class="filter-checkbox"><input type="checkbox" id="cdxExcludeForks"> <i class="fa-solid fa-code-fork"></i> Hide Forks</label>

                    <hr style="margin: 8px 0; border-color: var(--glass-border);">
                    <details class="cdx-sources"><summary><i class="fa-solid fa-globe"></i> Only from these sites</summary>${sourceChecklist('cdxSourceList')}</details>
                    <details class="cdx-sources"><summary><i class="fa-solid fa-ban"></i> Never from these sites</summary>${sourceChecklist('cdxNotSourceList')}</details>

                    <hr style="margin: 8px 0; border-color: var(--glass-border);">
                    <div class="dropdown-section-title">Library:</div>
                    <label class="filter-checkbox"><input type="checkbox" id="cdxFilterHideOwned"> <i class="fa-solid fa-check"></i> Hide Owned Characters</label>
                    <label class="filter-checkbox"><input type="checkbox" id="cdxFilterHidePossible"> <i class="fa-solid fa-check" style="color: #f0a500;"></i> Hide Possible Matches</label>

                    <div class="cdx-filter-actions">
                        <button type="button" id="cdxClearFilters" class="glass-btn">Clear</button>
                        <button type="button" id="cdxApplyFilters" class="glass-btn cdx-primary"><i class="fa-solid fa-check"></i> Apply</button>
                    </div>
                </div>
            </div>

            <div class="browse-more-filters" style="position: relative;">
                <button id="cdxPresetsBtn" class="glass-btn" title="Saved searches">
                    <i class="fa-solid fa-bookmark"></i> <span>Presets</span>
                </button>
                <div id="cdxPresetsDropdown" class="dropdown-menu cdx-presets hidden">
                    <div class="dropdown-section-title"><i class="fa-solid fa-bookmark"></i> Saved searches</div>
                    <div id="cdxPresetList"></div>
                    <hr style="margin: 8px 0; border-color: var(--glass-border);">
                    <div class="cdx-preset-save">
                        <input type="text" id="cdxPresetName" class="glass-input-small" placeholder="Name this search" maxlength="60" autocomplete="off">
                        <button type="button" id="cdxPresetSave" class="glass-btn cdx-primary"><i class="fa-solid fa-floppy-disk"></i> Save</button>
                    </div>
                    <div class="cdx-hint">Saves the text, the sort and every filter. Saving under an existing name replaces it.</div>
                    <hr style="margin: 8px 0; border-color: var(--glass-border);">
                    <label class="filter-checkbox"><input type="checkbox" id="cdxRestoreLast"> Come back to my last search</label>
                </div>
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
                        <p class="browse-char-meta">by <span id="cdxCharCreator" class="browse-meta-identity">Creator</span><span id="cdxCharCreatorSource"></span></p>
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
        cdxPage++;
        loadCharacters(true);
    }

    init() {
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
        if (!cdxRestored && defaults.sort && CARDEX_SORTS.some(s => s.value === defaults.sort)) {
            cdxSearch = { ...cdxSearch, sort: defaults.sort };
            setVal('cdxSortSelect', defaults.sort);
            updateOpenOnSiteLink();
        }
        if (defaults.hideOwned) {
            cdxHideOwned = true;
            const el = document.getElementById('cdxFilterHideOwned');
            if (el) el.checked = true;
        }
        if (defaults.hidePossible) {
            cdxHidePossible = true;
            const el = document.getElementById('cdxFilterHidePossible');
            if (el) el.checked = true;
        }
        updateFiltersButton();
    }

    activate(container, options = {}) {
        if (options.domRecreated) {
            cdxSessionStarted = true;
            cdxSearch = startingSearch();
            cdxRows = [];
            cdxPage = 1;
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

        // Test for real cards, not child nodes: an aborted load leaves skeletons
        const grid = document.getElementById('cdxGrid');
        const painted = !!grid?.querySelector('.browse-card');
        if (cdxRows.length === 0) {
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
