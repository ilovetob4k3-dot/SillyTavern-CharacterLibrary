// JannyBrowseView - JannyAI browse/search UI for the Online tab

import { BrowseView } from '../browse-view.js';
import { normalizeJannyState, jannyQuery, jannyCount, reduceJanny } from './janny-filters.js';
import { jannySheetSpec } from './janny-sheet.js';
import CoreAPI from '../../core-api.js';
import { isJanitorBridgeAvailable, warmJanitorClearance } from '../janitor-bridge.js';
import { IMG_PLACEHOLDER, formatNumber, BROWSE_PURIFY_CONFIG, skeletonLines, deferRender, deferCall, isMobileMode, finishBrowseImport, renderBrowseError } from '../provider-utils.js';
import {
    JANNY_IMAGE_BASE,
    JANNY_SITE_BASE,
    TAG_MAP,
    meiliMultiSearch,
    slugify,
    stripHtml,
    resolveTagNames
} from './janny-api.js';

const {
    onElement: on,
    showToast,
    escapeHtml,
    debugLog,
    getSetting,
    checkCharacterForDuplicatesAsync,
    showPreImportDuplicateWarning,
    deleteCharacter,
    getCharacterGalleryId,
    formatRichText,
    safePurify,
    renderCreatorNotesSecure,
    renderCardHtmlSecure,
    cleanupCreatorNotesContainer,
    getProviderExcludeTags,
    renderLoadingState,
    renderSkeletonGrid,
} = CoreAPI;

// ========================================
// CONSTANTS
// ========================================



// ========================================
// STATE
// ========================================

let jannyCharacters = [];
// Wired once per page: the grid's delegated handlers (cleared on a new DOM) and the preview and
// sign-in boxes, which persist across source switches.
let delegatesInitialized = false;
let modalEventsAttached = false;
let jannyCurrentPage = 1;
let jannyHasMore = true;
let jannyIsLoading = false;
let jannyLoadToken = 0;
let jannySelectedChar = null;
let jannyGridRenderedCount = 0;

/** The search in force: what the filter sheet edits and a saved search keeps (janny-filters.js). */
let jannySearch = normalizeJannyState({}).state;
/** Tag counts of the last search (its facets), for the sheet's tag chips. */
let jannyFacets = null;

let view; // module-scoped BrowseView instance reference (set once in constructor)

// ========================================
// SEARCH API
// ========================================

async function searchJanny({ page = 1, limit = 80 } = {}) {
    const q = jannyQuery(jannySearch);
    return meiliMultiSearch({
        search: q.search,
        page,
        limit,
        filters: q.filters,
        // isNsfw for the real count (totalHits stops at 4000), tagIds for the sheet's tag chips
        facets: ['isNsfw', 'tagIds'],
        sort: q.sort,
        highlight: true,
        attributesToSearchOn: q.attributesToSearchOn,
        matchingStrategy: q.matchingStrategy,
    });
}

/** The line over the grid: how many cards the search has, and how far JannyAI lets you browse. */
function setResultLine(total) {
    const el = view?.provider && document.getElementById(`${view.provider.id}ResultLine`);
    if (!el) return;
    const n = (x) => Number(x).toLocaleString('en-US');
    el.textContent = total == null ? '' : total > 4000 ? `${n(total)} cards · the first 4,000 can be browsed` : `${n(total)} card${total === 1 ? '' : 's'}`;
}

// ========================================
// LOCAL LIBRARY LOOKUP
// ========================================

function isCharInLocalLibrary(jannyChar) {
    if (jannyChar.id && view._lookup.byProviderId.has(String(jannyChar.id))) return true;

    const name = (jannyChar.name || '').toLowerCase().trim();
    const creator = (jannyChar.creatorUsername || '').toLowerCase().trim();
    if (name && creator && view._lookup.byNameAndCreator.has(`${name}|${creator}`)) return true;

    return false;
}

function isCharPossibleMatchObj(h) {
    if (isCharInLocalLibrary(h)) return false;
    return view.isCharPossibleMatch(h.name || '', h.creatorUsername || '');
}

// ========================================
// CARD RENDERING
// ========================================

function applyTagsClamp(tagsEl) {
    if (!tagsEl) return;

    const existingToggle = tagsEl.querySelector('.browse-tags-more');
    if (existingToggle) existingToggle.remove();

    tagsEl.querySelectorAll('.browse-tag-hidden').forEach(tag => {
        tag.classList.remove('browse-tag-hidden');
    });

    tagsEl.classList.remove('browse-tags-collapsed', 'browse-tags-expanded');

    const tags = Array.from(tagsEl.querySelectorAll('.browse-tag'));
    if (!tags.length) return;

    tagsEl.classList.add('browse-tags-collapsed');

    const maxHeightValue = getComputedStyle(tagsEl).getPropertyValue('--browse-tags-max-height').trim();
    const maxHeight = parseFloat(maxHeightValue) || tagsEl.clientHeight || 64;

    let overflowIndex = -1;
    for (let i = 0; i < tags.length; i++) {
        const tag = tags[i];
        const tagBottom = tag.offsetTop + tag.offsetHeight;
        if (tagBottom > maxHeight + 2) {
            overflowIndex = i;
            break;
        }
    }

    if (overflowIndex === -1) {
        tagsEl.classList.remove('browse-tags-collapsed');
        return;
    }

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'browse-tag browse-tags-more';
    toggle.textContent = '...';
    toggle.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isCollapsed = tagsEl.classList.contains('browse-tags-collapsed');
        if (isCollapsed) {
            tagsEl.classList.remove('browse-tags-collapsed');
            tagsEl.classList.add('browse-tags-expanded');
            tagsEl.querySelectorAll('.browse-tag-hidden').forEach(tag => tag.classList.remove('browse-tag-hidden'));
            tagsEl.appendChild(toggle);
        } else {
            applyTagsClamp(tagsEl);
        }
    });

    const insertIndex = Math.max(overflowIndex - 1, 0);
    tagsEl.insertBefore(toggle, tags[insertIndex]);
    for (let i = insertIndex; i < tags.length; i++) {
        tags[i].classList.add('browse-tag-hidden');
    }
}

function createJannyCard(hit) {
    const name = hit.name || 'Unknown';
    const desc = stripHtml(hit.description) || '';
    const avatarUrl = hit.avatar ? `${JANNY_IMAGE_BASE}${hit.avatar}` : '/img/ai4.png';
    const tags = resolveTagNames(hit.tagIds).slice(0, 3);
    const tokens = formatNumber(hit.totalToken || 0);
    const charId = hit.id || '';
    const slug = slugify(name);
    const creatorName = hit.creatorUsername || '';
    const inLibrary = isCharInLocalLibrary(hit);
    const possibleTier = inLibrary ? null : view.getPossibleMatchTier(hit.name || '', creatorName);
    const possibleMatch = !!possibleTier?.show;

    const badges = [];
    if (inLibrary) {
        badges.push('<span class="browse-feature-badge in-library" title="In Your Library"><i class="fa-solid fa-check"></i></span>');
    } else if (possibleMatch) {
        badges.push(`<span class="browse-feature-badge possible-library pl-${possibleTier.tier}" title="${possibleTier.tooltip}"><i class="fa-solid fa-check"></i></span>`);
    }

    const createdDate = hit.createdAt
        ? new Date(hit.createdAt).toLocaleDateString()
        : (hit.createdAtStamp ? new Date(hit.createdAtStamp * 1000).toLocaleDateString() : '');
    const dateInfo = createdDate ? `<span class="browse-card-date"><i class="fa-solid fa-clock"></i> ${createdDate}</span>` : '';

    const cardClass = inLibrary ? 'browse-card in-library' : possibleMatch ? 'browse-card possible-library' : 'browse-card';

    return `
        <div class="${cardClass}" data-janny-id="${escapeHtml(String(charId))}" data-slug="${escapeHtml(slug)}" ${desc ? `title="${escapeHtml(desc)}"` : ''}>
            <div class="browse-card-image">
                <img data-src="${escapeHtml(avatarUrl)}" src="${IMG_PLACEHOLDER}" alt="${escapeHtml(name)}" decoding="async" fetchpriority="low" onerror="this.dataset.failed='1';this.src='/img/ai4.png'">
                ${badges.length > 0 ? `<div class="browse-feature-badges">${badges.join('')}</div>` : ''}
            </div>
            <div class="browse-card-body">
                <div class="browse-card-name">${escapeHtml(name)}</div>
                ${creatorName ? `<span class="browse-card-creator-link" data-author="${escapeHtml(creatorName)}" title="Click to see all characters by ${escapeHtml(creatorName)}">${escapeHtml(creatorName)}</span>` : ''}
                <div class="browse-card-tags">
                    ${tags.map(t => `<span class="browse-card-tag" title="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join('')}
                </div>
            </div>
            <div class="browse-card-footer">
                <span class="browse-card-stat" title="Tokens"><i class="fa-solid fa-font"></i> ${tokens}</span>
                ${dateInfo}
            </div>
        </div>
    `;
}

// ========================================
// IMAGE OBSERVER
// ========================================

function observeNewCards() {
    const grid = document.getElementById('jannyGrid');
    if (grid) jannyBrowseView.observeImages(grid);
}

// ========================================
// GRID RENDERING
// ========================================

function renderGrid(characters, append = false) {
    const grid = document.getElementById('jannyGrid');
    if (!grid) return;

    if (!append) {
        grid.innerHTML = '';
        jannyGridRenderedCount = 0;
    }

    const startIdx = jannyGridRenderedCount;
    const html = characters.slice(startIdx).map(c => createJannyCard(c)).join('');
    grid.insertAdjacentHTML('beforeend', html);
    jannyGridRenderedCount = characters.length;

    observeNewCards(startIdx);
    updateLoadMore();
}

function updateLoadMore() {
    jannyBrowseView.updateLoadMoreVisibility('jannyLoadMore', jannyHasMore, jannyCharacters.length > 0);
}

// ========================================
// SEARCH / LOAD
// ========================================

async function loadCharacters(append = false) {
    if (append && jannyIsLoading) return;
    const thisToken = ++jannyLoadToken;
    jannyIsLoading = true;

    const grid = document.getElementById('jannyGrid');
    const loadMoreBtn = document.getElementById('jannyLoadMoreBtn');

    if (!append && grid) {
        renderSkeletonGrid(grid);
    }

    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
    }

    try {
        const data = await searchJanny({ page: jannyCurrentPage, limit: 80 });

        if (thisToken !== jannyLoadToken) return;
        if (!delegatesInitialized) return;

        const result = data?.results?.[0];
        let hits = result?.hits || [];
        const totalPages = result?.totalPages || 1;
        if (!append) {
            jannyFacets = result?.facetDistribution?.tagIds || null;
            setResultLine(jannyCount(result));
            view?.refreshFilterSheet();
        }

        // Client-side: persistent exclude tags from settings
        const jannyPersistentExclude = getProviderExcludeTags('janny');
        if (jannyPersistentExclude.length > 0) {
            const lowerExclude = jannyPersistentExclude.map(t => t.toLowerCase());
            hits = hits.filter(h => {
                const names = resolveTagNames(h.tagIds).map(n => n.toLowerCase());
                return !lowerExclude.some(et => names.includes(et));
            });
        }

        // Client-side: hide owned / possible match characters
        if (jannySearch.hideOwned) {
            hits = hits.filter(h => !isCharInLocalLibrary(h));
        }
        if (jannySearch.hidePossible) {
            hits = hits.filter(h => !isCharPossibleMatchObj(h));
        }

        // Auto-fetch when client-side filters remove too many results
        const hasClientFilters = jannySearch.hideOwned || jannySearch.hidePossible || jannyPersistentExclude.length > 0;
        if (hasClientFilters && jannyCurrentPage < totalPages) {
            let autoFetches = 0;
            while (hits.length < 80 && jannyCurrentPage < totalPages && autoFetches < 3 && delegatesInitialized) {
                autoFetches++;
                jannyCurrentPage++;
                const moreData = await searchJanny({ page: jannyCurrentPage, limit: 80 });
                if (thisToken !== jannyLoadToken || !delegatesInitialized) return;
                const moreResult = moreData?.results?.[0];
                let moreHits = moreResult?.hits || [];
                if (jannyPersistentExclude.length > 0) {
                    const lowerExclude = jannyPersistentExclude.map(t => t.toLowerCase());
                    moreHits = moreHits.filter(h => {
                        const names = resolveTagNames(h.tagIds).map(n => n.toLowerCase());
                        return !lowerExclude.some(et => names.includes(et));
                    });
                }
                if (jannySearch.hideOwned) moreHits = moreHits.filter(h => !isCharInLocalLibrary(h));
                if (jannySearch.hidePossible) moreHits = moreHits.filter(h => !isCharPossibleMatchObj(h));
                hits = hits.concat(moreHits);
            }
            if (autoFetches > 0) {
                debugLog(`[JannyBrowse] Auto-fetched ${autoFetches} extra page(s) to compensate for "hide owned" filter`);
            }
        }

        if (append) {
            const existingIds = new Set(jannyCharacters.map(c => c.id));
            jannyCharacters = jannyCharacters.concat(hits.filter(h => !h.id || !existingIds.has(h.id)));
        } else {
            jannyCharacters = hits;
        }

        jannyHasMore = jannyCurrentPage < totalPages;

        renderGrid(jannyCharacters, append);

        if (!append && jannyCharacters.length === 0) {
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--text-muted);">
                    <i class="fa-solid fa-ghost" style="font-size: 2rem; opacity: 0.5;"></i>
                    <p style="margin-top: 12px; font-weight: 600;">No matches on JannyAI</p>
                    <p style="margin-top: 8px; font-size: 0.9em;">Try a different search term or relax your tag filters. JannyAI search is keyword-based, broad terms tend to surface more results.</p>
                </div>
            `;
        }

        debugLog('[JannyBrowse] Loaded', hits.length, 'characters, page', jannyCurrentPage, '/', totalPages);

    } catch (err) {
        if (thisToken !== jannyLoadToken) return;
        console.error('[JannyBrowse] Search error:', err);
        showToast(`JannyAI search failed: ${err.message}`, 'error');
        if (!append) setResultLine(null);
        if (!append && grid) {
            renderBrowseError(grid, {
                provider: 'janny',
                error: err,
                message: `Search failed: ${err.message}`,
                flags: { nsfw: jannySearch.content !== 'sfw' },
                retry: () => loadCharacters(false),
            });
        }
    } finally {
        if (thisToken === jannyLoadToken) {
            jannyIsLoading = false;
            if (loadMoreBtn) {
                loadMoreBtn.disabled = false;
                loadMoreBtn.innerHTML = '<i class="fa-solid fa-plus"></i> Load More';
            }
        }
    }
}

// ========================================
// PREVIEW MODAL
// ========================================

let jannyDetailFetchToken = 0;
let jannyDetailFetchPromise = null;

function openPreviewModal(hit) {
    jannyBrowseView.offerSaveInPreview(hit);
    jannySelectedChar = hit;

    const modal = document.getElementById('jannyCharModal');
    if (!modal) return;
    CoreAPI.resetBrowseSectionCollapseState(modal);

    const name = hit.name || 'Unknown';
    const creatorNotes = stripHtml(hit.description) || '';
    const avatarUrl = hit.avatar ? `${JANNY_IMAGE_BASE}${hit.avatar}` : '/img/ai4.png';
    const tags = resolveTagNames(hit.tagIds);
    const tokens = formatNumber(hit.totalToken || 0);
    const charId = hit.id || '';
    const slug = slugify(name);
    const jannyUrl = `${JANNY_SITE_BASE}/characters/${charId}_character-${slug}`;
    const inLibrary = isCharInLocalLibrary(hit);
    const possibleMatch = !inLibrary && view.isCharPossibleMatch(hit.name || '', hit.creatorUsername || '');

    const createdDate = hit.createdAt
        ? new Date(hit.createdAt).toLocaleDateString()
        : (hit.createdAtStamp ? new Date(hit.createdAtStamp * 1000).toLocaleDateString() : '');

    // Header
    const avatarImg = document.getElementById('jannyCharAvatar');
    avatarImg.src = avatarUrl;
    avatarImg.onerror = () => { avatarImg.src = '/img/ai4.png'; };
    BrowseView.adjustPortraitPosition(avatarImg);
    document.getElementById('jannyCharName').textContent = name;
    document.getElementById('jannyCharCreator').textContent = hit.creatorUsername || hit.creatorId || 'Unknown';
    document.getElementById('jannyOpenInBrowserBtn').href = jannyUrl;

    // Stats
    document.getElementById('jannyCharTokens').textContent = tokens;
    document.getElementById('jannyCharDate').textContent = createdDate || 'Unknown';

    // Tags
    const tagsEl = document.getElementById('jannyCharTags');
    tagsEl.innerHTML = tags.map(t => `<span class="browse-tag">${escapeHtml(t)}</span>`).join('');
    requestAnimationFrame(() => applyTagsClamp(tagsEl));

    // Creator's Notes (website description - may include inline images from ella.janitorai.com)
    const rawDescription = hit.description || '';
    const creatorNotesSection = document.getElementById('jannyCharCreatorNotesSection');
    const creatorNotesEl = document.getElementById('jannyCharCreatorNotes');
    if (rawDescription.trim()) {
        creatorNotesSection.style.display = 'block';
        if (creatorNotesEl && !creatorNotesEl.querySelector('iframe')) creatorNotesEl.innerHTML = skeletonLines(3);
        deferCall(creatorNotesEl, () => renderCreatorNotesSecure(rawDescription, name, creatorNotesEl));
    } else {
        creatorNotesSection.style.display = 'none';
        if (creatorNotesEl) creatorNotesEl.innerHTML = '';
    }

    // Skeletons across all heavy sections during the fetchAndPopulate network wait.
    const descSection = document.getElementById('jannyCharDescriptionSection');
    const descEl = document.getElementById('jannyCharDescription');
    const scenarioSection = document.getElementById('jannyCharScenarioSection');
    const scenarioEl = document.getElementById('jannyCharScenario');
    const firstMsgSection = document.getElementById('jannyCharFirstMsgSection');
    const firstMsgEl = document.getElementById('jannyCharFirstMsg');
    const examplesSection = document.getElementById('jannyCharExamplesSection');
    const examplesEl = document.getElementById('jannyCharExamples');
    if (descSection && descEl) { descSection.style.display = 'block'; descEl.innerHTML = skeletonLines(3); }
    if (scenarioSection && scenarioEl) { scenarioSection.style.display = 'block'; scenarioEl.innerHTML = skeletonLines(2); }
    if (firstMsgSection && firstMsgEl) { firstMsgSection.style.display = 'block'; firstMsgEl.innerHTML = skeletonLines(4); }
    if (examplesSection && examplesEl) { examplesSection.style.display = 'block'; examplesEl.innerHTML = skeletonLines(3); }

    // Import button state
    const importBtn = document.getElementById('jannyImportBtn');
    if (inLibrary) {
        importBtn.innerHTML = '<i class="fa-solid fa-check"></i> In Library';
        importBtn.classList.add('secondary');
        importBtn.classList.remove('primary', 'warning');
    } else if (possibleMatch) {
        importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import (Possible Match)';
        importBtn.classList.add('warning');
        importBtn.classList.remove('primary', 'secondary');
    } else {
        importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import';
        importBtn.classList.add('primary');
        importBtn.classList.remove('secondary', 'warning');
    }
    importBtn.disabled = false;

    modal.classList.remove('hidden');
    const charBody = modal.querySelector('.browse-char-body');
    if (charBody) charBody.scrollTop = 0;

    // Fetch full details in background - store promise so Import can await it
    const fetchToken = ++jannyDetailFetchToken;
    jannyDetailFetchPromise = fetchAndPopulateDetails(hit, fetchToken);
}

async function fetchAndPopulateDetails(hit, token) {
    const charId = hit.id || '';
    const slug = slugify(hit.name || 'character');
    const name = hit.name || 'Unknown';

    try {
        const provider = CoreAPI.getProvider('jannyai');
        if (!provider) return;

        let charData = null;
        try {
            const data = await provider.fetchMetadata(`${charId}_character-${slug}`);
            if (data) charData = data;
        } catch (e) {
            console.warn('[JannyBrowse] Detail fetch failed:', e.message);
        }

        // Stale check - user may have opened a different card
        if (token !== jannyDetailFetchToken) return;

        if (!charData) {
            const descSection = document.getElementById('jannyCharDescriptionSection');
            const descEl = document.getElementById('jannyCharDescription');
            if (descSection && descEl) {
                descSection.style.display = 'block';
                descEl.innerHTML = isJanitorBridgeAvailable()
                    ? '<em style="color: var(--text-secondary, #888)">JannyAI\'s Cloudflare wall blocked the definition fetch. Your Cloudflare pass may have expired: open jannyai.com in this browser, let it load, then reopen this preview. Importing now would save a card with no definition or greeting.</em>'
                    : '<em style="color: var(--text-secondary, #888)">JannyAI now Cloudflare-gates card definitions. Install or update the companion userscript (extras/cl-janitor-bridge.user.js) for reliable access. Importing without it would save a card with no definition or greeting.</em>';
            }
            return;
        }

        // Store full data on the selected char for import
        if (jannySelectedChar?.id === hit.id) {
            jannySelectedChar._fullData = charData;
        }

        // Update creator display with scraped username (MeiliSearch only has UUID)
        if (charData.creatorUsername && token === jannyDetailFetchToken) {
            const creatorEl = document.getElementById('jannyCharCreator');
            if (creatorEl) creatorEl.textContent = charData.creatorUsername;
            if (jannySelectedChar?.id === hit.id) {
                jannySelectedChar.creatorUsername = charData.creatorUsername;
            }
        }

        const personality = charData.personality || '';
        const scenario = charData.scenario || '';
        const firstMessage = charData.firstMessage || '';
        const exampleDialogs = charData.exampleDialogs || '';

        const descSection = document.getElementById('jannyCharDescriptionSection');
        const descEl = document.getElementById('jannyCharDescription');
        if (descSection) {
            if (personality) {
                descSection.style.display = 'block';
                if (descEl) deferCall(descEl, () => renderCardHtmlSecure(personality, name, descEl));
            } else {
                descSection.style.display = 'none';
            }
        }

        const scenarioSection = document.getElementById('jannyCharScenarioSection');
        const scenarioEl = document.getElementById('jannyCharScenario');
        if (scenarioSection && scenario) {
            scenarioSection.style.display = 'block';
            if (scenarioEl) deferRender(scenarioEl, () => safePurify(formatRichText(scenario, name, true), BROWSE_PURIFY_CONFIG));
        } else if (scenarioSection) {
            scenarioSection.style.display = 'none';
        }

        const firstMsgSection = document.getElementById('jannyCharFirstMsgSection');
        const firstMsgEl = document.getElementById('jannyCharFirstMsg');
        if (firstMsgSection && firstMessage) {
            firstMsgSection.style.display = 'block';
            if (firstMsgEl) {
                deferRender(firstMsgEl, () => safePurify(formatRichText(firstMessage, name, true), BROWSE_PURIFY_CONFIG));
                firstMsgEl.dataset.fullContent = firstMessage;
            }
        } else if (firstMsgSection) {
            firstMsgSection.style.display = 'none';
        }

        const examplesSection = document.getElementById('jannyCharExamplesSection');
        const examplesEl = document.getElementById('jannyCharExamples');
        if (examplesSection && exampleDialogs) {
            examplesSection.style.display = 'block';
            if (examplesEl) deferRender(examplesEl, () => safePurify(formatRichText(exampleDialogs, name, true), BROWSE_PURIFY_CONFIG));
        } else if (examplesSection) {
            examplesSection.style.display = 'none';
        }
    } catch (err) {
        debugLog('[JannyBrowse] Detail fetch error:', err);
        if (token === jannyDetailFetchToken) {
            const descEl = document.getElementById('jannyCharDescription');
            if (descEl) descEl.innerHTML = '<em style="color: var(--text-secondary, #888)">Could not load character definition. Importing now would save a card with no definition or greeting; retry before importing.</em>';
        }
    }
}

function cleanupJannyCharModal() {
    BrowseView.closeAvatarViewer();
    CoreAPI.setBrowseAltGreetings(null);
    const creatorEl = document.getElementById('jannyCharCreator');
    if (creatorEl) creatorEl.textContent = '';
    const sectionIds = [
        'jannyCharDescription',
        'jannyCharScenario',
        'jannyCharFirstMsg',
        'jannyCharExamples',
        'jannyCharTags',
    ];
    for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    }
    const notesEl = document.getElementById('jannyCharCreatorNotes');
    if (notesEl) cleanupCreatorNotesContainer(notesEl);
}

function closePreviewModal() {
    jannyDetailFetchToken++;
    jannyDetailFetchPromise = null;
    cleanupJannyCharModal();
    const modal = document.getElementById('jannyCharModal');
    if (modal) modal.classList.add('hidden');
    jannySelectedChar = null;
}

// ========================================
// IMPORT
// ========================================

async function importCharacter(charData) {
    let replaceGuard = null;   // puts the old card back if the new one is never written
    if (!charData?.id) return;

    const charId = charData.id;
    const slug = slugify(charData.name || 'character');
    const identifier = `${charId}_character-${slug}`;

    const importBtn = document.getElementById('jannyImportBtn');
    if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking...';
    }

    let inheritedGalleryId = null;

    try {
        const provider = CoreAPI.getProvider('jannyai');
        if (!provider?.importCharacter) throw new Error('JannyAI provider not available');

        // Wait for the detail fetch to finish so _fullData is populated
        if (jannyDetailFetchPromise) {
            try { await jannyDetailFetchPromise; } catch { /* ignore */ }
        }

        const fallbackData = charData._fullData || charData;
        if (!fallbackData.tagIds && charData.tagIds) {
            fallbackData.tagIds = charData.tagIds;
        }

        const charName = fallbackData.name || charData.name || '';
        const charCreator = charData.creatorUsername || fallbackData.creatorUsername || '';

        // === PRE-IMPORT DUPLICATE CHECK ===
        const duplicateMatches = await checkCharacterForDuplicatesAsync({
            name: charName,
            creator: charCreator,
            fullPath: identifier,
            description: fallbackData.personality || fallbackData.description || '',
            first_mes: fallbackData.firstMessage || '',
            scenario: fallbackData.scenario || ''
        });

        if (duplicateMatches && duplicateMatches.length > 0) {
            if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-exclamation-triangle"></i> Duplicate found...';

            const avatarUrl = charData.avatar ? `${JANNY_IMAGE_BASE}${charData.avatar}` : '/img/ai4.png';
            const result = await showPreImportDuplicateWarning({
                name: charName,
                creator: charCreator,
                fullPath: identifier,
                avatarUrl
            }, duplicateMatches);

            if (result.choice === 'skip') {
                showToast('Import cancelled', 'info');
                if (importBtn) {
                    importBtn.disabled = false;
                    importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import';
                }
                return;
            }

            if (result.choice === 'replace') {
                const toReplace = duplicateMatches[0].char;
                inheritedGalleryId = getCharacterGalleryId(toReplace);
                if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Replacing...';
                replaceGuard = await CoreAPI.deleteCharacterForReplace(toReplace);
                const deleteSuccess = replaceGuard.deleted;
                if (!deleteSuccess) {
                    console.warn('[JannyBrowse] Could not delete existing character, proceeding with import anyway');
                }
            }
        }
        // === END DUPLICATE CHECK ===

        if (importBtn) importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Importing...';

        const result = await provider.importCharacter(identifier, fallbackData, { inheritedGalleryId });
        if (!result.success) throw new Error(result.error || 'Import failed');
        replaceGuard = null;   // the new card is written: nothing to put back

        const mediaUrls = result.embeddedMediaUrls || [];
        const galleryPageUrls = result.galleryPageUrls || [];
        const showSummary = (mediaUrls.length > 0 || galleryPageUrls.length > 0)
            && getSetting('importMediaAction') !== 'none';

        const summaryArgs = {
            mediaCharacters: [{
                characterName: result.characterName,
                name: result.characterName,
                fileName: result.fileName,
                avatar: result.fileName,
                galleryId: result.galleryId,
                mediaUrls,
                galleryPageUrls,
                cardData: result.cardData
            }]
        };

        await finishBrowseImport({
            view,
            summaryArgs,
            showSummary,
            closePreview: closePreviewModal,
            importBtn,
            characterName: result.characterName,
            avatarFileName: result.fileName,
            markImported: () => markCardAsImported(charId),
        });

    } catch (err) {
        console.error('[JannyBrowse] Import failed:', err);
        // a Replace whose new card was never written puts the old one back
        const back = await replaceGuard?.restore();
        showToast(`Import failed: ${err.message}` + (back ? '. The character it was replacing was put back as it was.' : ''), 'error');
        if (importBtn) {
            importBtn.disabled = false;
            importBtn.innerHTML = '<i class="fa-solid fa-download"></i> Import';
        }
    }
}

function markCardAsImported(charId) {
    const grid = document.getElementById('jannyGrid');
    if (!grid) return;
    const card = grid.querySelector(`[data-janny-id="${CSS.escape(String(charId))}"]`);
    if (!card) return;
    card.classList.add('in-library');
    card.classList.remove('possible-library');
    let badgesEl = card.querySelector('.browse-feature-badges');
    if (!badgesEl) {
        const imgWrap = card.querySelector('.browse-card-image');
        if (imgWrap) {
            imgWrap.insertAdjacentHTML('beforeend', '<div class="browse-feature-badges"></div>');
            badgesEl = imgWrap.querySelector('.browse-feature-badges');
        }
    }
    if (badgesEl) {
        badgesEl.querySelector('.possible-library')?.remove();
        if (!badgesEl.querySelector('.in-library')) {
            badgesEl.insertAdjacentHTML('afterbegin', '<span class="browse-feature-badge in-library" title="In Your Library"><i class="fa-solid fa-check"></i></span>');
        }
    }
}

// ========================================
// TAGS RENDERING
// ========================================

const ALL_TAGS = Object.entries(TAG_MAP)
    .map(([id, name]) => ({ id: Number(id), name }))
    .sort((a, b) => a.name.localeCompare(b.name));

function initJannyView() {
    if (delegatesInitialized) return;
    delegatesInitialized = true;

    // Grid card click → open preview (delegation)
    const grid = document.getElementById('jannyGrid');
    if (grid) {
        grid.addEventListener('click', (e) => {
            const authorLink = e.target.closest('.browse-card-creator-link');
            if (authorLink) {
                e.stopPropagation();
                const author = authorLink.dataset.author;
                if (author) filterByAuthor(author);
                return;
            }

            const card = e.target.closest('.browse-card');
            if (!card) return;
            const charId = card.dataset.jannyId;
            if (!charId) return;
            const hit = jannyCharacters.find(c => String(c.id) === charId);
            if (hit) openPreviewModal(hit);
        });
    }

    // The search box over the grid (the phone's search bar opens the sheet instead)
    on('jannySearchInput', 'keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            doSearch();
        }
    });
    on('jannySearchInput', 'input', (e) => {
        const clearBtn = document.getElementById('jannyClearSearchBtn');
        if (clearBtn) clearBtn.classList.toggle('hidden', !e.target.value.trim());
    });
    on('jannySearchBtn', 'click', () => doSearch());
    on('jannyClearSearchBtn', 'click', () => {
        jannySearch = { ...reduceJanny(jannySearch, { type: 'set', key: 'q', value: '' }), author: '' };
        runSearch();
    });

    on('jannyLoadMoreBtn', 'click', () => {
        jannyCurrentPage++;
        loadCharacters(true);
    });
    on('jannyFiltersBtn', 'click', () => jannyBrowseView.openFilterSheet());
    on('jannyRefreshBtn', 'click', () => {
        jannyCurrentPage = 1;
        loadCharacters(false);
    });

    // ── Preview modal events (only attach once - modal DOM persists across provider switches) ──
    if (!modalEventsAttached) {
        modalEventsAttached = true;

        const jannyOverlay = document.getElementById('jannyCharModal');
        BrowseView.wireTitleScroll(document.getElementById('jannyCharName'), jannyOverlay, jannyOverlay?.querySelector('.browse-char-modal'));

        on('jannyCharClose', 'click', () => closePreviewModal());

        const creatorLink = document.getElementById('jannyCharCreator');
        if (creatorLink) {
            creatorLink.addEventListener('click', (e) => {
                e.preventDefault();
                const name = creatorLink.textContent.trim();
                if (name && name !== 'Unknown') {
                    closePreviewModal();
                    filterByAuthor(name);
                }
            });
        }

        // Avatar click → full-size image viewer (desktop only at event time; on mobile
        // bail before stopPropagation so the delegated tap runs)
        const jannyAvatar = document.getElementById('jannyCharAvatar');
        if (jannyAvatar) {
            jannyAvatar.addEventListener('click', (e) => {
                if (isMobileMode()) return;
                e.stopPropagation();
                if (!jannyAvatar.src || jannyAvatar.src.endsWith('/img/ai4.png')) return;
                BrowseView.openAvatarViewer(jannyAvatar.src);
            });
        }

        on('jannyImportBtn', 'click', () => {
            if (jannySelectedChar) importCharacter(jannySelectedChar);
        });

        const modalOverlay = document.getElementById('jannyCharModal');
        if (modalOverlay) {
            modalOverlay.addEventListener('click', (e) => {
                if (e.target === modalOverlay) closePreviewModal();
            });
        }

        window.registerOverlay?.({ id: 'jannyCharModal', tier: 7, close: () => closePreviewModal() });
    }
}

/** Runs the search in force from its first page, and shows it in the box, the chips and the sheet. */
function runSearch() {
    syncSearchBox();
    jannyCurrentPage = 1;
    jannyCharacters = [];
    jannyBrowseView.refreshSheetTop();
    loadCharacters(false);
}

function syncSearchBox() {
    const input = document.getElementById('jannySearchInput');
    if (input && document.activeElement !== input) input.value = jannySearch.q;
    document.getElementById('jannyClearSearchBtn')?.classList.toggle('hidden', !jannySearch.q && !jannySearch.author);
}

/** Enter in the box over the grid: those words, in place of an author search. */
function doSearch() {
    const val = (document.getElementById('jannySearchInput')?.value || '').trim();
    jannySearch = { ...reduceJanny(jannySearch, { type: 'set', key: 'q', value: val }), author: '' };
    runSearch();
}

/** JannyAI has no author filter: an author is searched by name (the "By …" chip takes it off). */
function filterByAuthor(authorName) {
    view._cdRef = { creatorName: authorName };
    jannySearch = { ...jannySearch, author: authorName, q: '', sort: 'relevant' };
    runSearch();
}

// ========================================
// BROWSE VIEW CLASS
// ========================================

class JannyBrowseView extends BrowseView {

    constructor(provider) {
        super(provider);
        view = this;
    }

    _extractProviderIds(char, idSet) {
        const jannyData = char.data?.extensions?.jannyai;
        if (jannyData?.id) idSet.add(String(jannyData.id));
    }

    get previewModalId() { return 'jannyCharModal'; }

    get savedCardAttr() { return 'jannyId'; }
    savedPreviewFor(card) {
        const key = card.dataset.jannyId;
        return key ? jannyCharacters.find(c => String(c.id) === key) || null : null;
    }
    savedKeyOf(hit) { return hit ? String(hit.id ?? '') : null; }
    savedInLibrary(hit) { return !!hit && isCharInLocalLibrary(hit); }

    getSettingsConfig() {
        return {
            browseSortOptions: [
                { value: 'newest', label: 'Newest' },
                { value: 'oldest', label: 'Oldest' },
                { value: 'tokens_desc', label: 'Most Tokens' },
                { value: 'tokens_asc', label: 'Least Tokens' },
            ],
            followingSortOptions: [],
            viewModes: [],
        };
    }

    closePreview() {
        closePreviewModal();
    }

    get mobileFilterIds() {
        // Search, sort and every filter are on the filter sheet
        return { sort: null, tags: 'jannyFiltersBtn', filters: null, nsfw: null, refresh: 'jannyRefreshBtn' };
    }

    // -- Filter sheet and saved searches contract --

    get supportsFilterSheet() { return true; }

    getSheetSpec() {
        return jannySheetSpec(this, { facets: () => jannyFacets });
    }

    getFilterState() {
        return normalizeJannyState(jannySearch).state;
    }

    applyFilterState(raw, { run = false } = {}) {
        const { state, dropped } = normalizeJannyState(raw);
        jannySearch = state;
        if (run) runSearch();
        else syncSearchBox();
        return dropped;
    }

    // SFW or NSFW is a preference: it stays as it is left, like Hide owned
    getFeatureKeys() { return ['content', 'hideOwned', 'hidePossible']; }

    // ── Filter Bar ──────────────────────────────────────────

    renderFilterBar() {
        // Search, sort and every filter are on the sheet; the toolbar keeps the ways in and out.
        return `
            <div class="browse-more-filters">
                <button id="jannyFiltersBtn" class="glass-btn" title="Search, sort and filters">
                    <i class="fa-solid fa-sliders"></i> <span>Filters</span>
                </button>
            </div>

            <button id="jannyRefreshBtn" class="glass-btn icon-only" title="Refresh">
                <i class="fa-solid fa-sync"></i>
            </button>
        `;
    }

    // ── Main View ───────────────────────────────────────────

    renderView() {
        return `
            <div id="jannyBrowseSection" class="browse-section">
                ${this.renderSheetTopArea()}
                <div class="browse-search-bar">
                    <div class="browse-search-input-wrapper">
                        <i class="fa-solid fa-search"></i>
                        <input type="search" id="jannySearchInput" placeholder="Search JannyAI characters..." autocomplete="one-time-code">
                        <button id="jannyClearSearchBtn" class="browse-search-clear hidden" title="Clear search">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                        <button id="jannySearchBtn" class="browse-search-submit">
                            <i class="fa-solid fa-arrow-right"></i>
                        </button>
                    </div>
                </div>

                <!-- Results Grid -->
                <div id="jannyGrid" class="browse-grid"></div>

                <!-- Load More -->
                <div class="browse-load-more" id="jannyLoadMore" style="display: none;">
                    <button id="jannyLoadMoreBtn" class="glass-btn">
                        <i class="fa-solid fa-plus"></i> Load More
                    </button>
                </div>
            </div>
        `;
    }

    // ── Modals ──────────────────────────────────────────────

    renderModals() {
        return `
    <div id="jannyCharModal" class="modal-overlay hidden">
        <div class="modal-glass browse-char-modal">
            <div class="modal-header">
                <div class="browse-char-header-info">
                    <img id="jannyCharAvatar" src="/img/ai4.png" alt="" class="browse-char-avatar">
                    <div>
                        <h2 id="jannyCharName">Character Name</h2>
                        <p class="browse-char-meta">
                            by <a id="jannyCharCreator" href="#" class="creator-link browse-meta-identity" title="Click to see all characters by this author">Creator</a>
                        </p>
                    </div>
                </div>
                <div class="modal-controls">
                    <a id="jannyOpenInBrowserBtn" href="#" target="_blank" class="action-btn secondary" title="Open on JannyAI">
                        <i class="fa-solid fa-external-link"></i> Open
                    </a>
                    <button id="jannyImportBtn" class="action-btn primary" title="Download to SillyTavern">
                        <i class="fa-solid fa-download"></i> Import
                    </button>
                    <button class="close-btn" id="jannyCharClose">&times;</button>
                </div>
            </div>
            <div class="browse-char-body">
                <div class="browse-char-meta-grid">
                    <div class="browse-char-stats">
                        <div class="browse-stat">
                            <i class="fa-solid fa-message"></i>
                            <span id="jannyCharTokens">0</span> tokens
                        </div>
                        <div class="browse-stat">
                            <i class="fa-solid fa-calendar"></i>
                            <span id="jannyCharDate">Unknown</span>
                        </div>
                    </div>
                    <div class="browse-char-tags" id="jannyCharTags"></div>
                </div>

                <!-- Creator's Notes (website description, may contain images) -->
                <div class="browse-char-section" id="jannyCharCreatorNotesSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="jannyCharCreatorNotes" data-label="Creator's Notes" data-icon="fa-solid fa-feather-pointed" title="Click to expand">
                        <i class="fa-solid fa-feather-pointed"></i> Creator's Notes
                    </h3>
                    <div id="jannyCharCreatorNotes" class="scrolling-text"></div>
                </div>

                <!-- Description (personality field) -->
                <div class="browse-char-section" id="jannyCharDescriptionSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="jannyCharDescription" data-label="Description" data-icon="fa-solid fa-scroll" title="Click to expand">
                        <i class="fa-solid fa-scroll"></i> Description
                    </h3>
                    <div id="jannyCharDescription" class="scrolling-text"></div>
                </div>

                <!-- Scenario -->
                <div class="browse-char-section" id="jannyCharScenarioSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="jannyCharScenario" data-label="Scenario" data-icon="fa-solid fa-theater-masks" title="Click to expand">
                        <i class="fa-solid fa-theater-masks"></i> Scenario
                    </h3>
                    <div id="jannyCharScenario" class="scrolling-text"></div>
                </div>

                <!-- Example Dialogs -->
                <div class="browse-char-section browse-section-collapsed" id="jannyCharExamplesSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="jannyCharExamples" data-label="Example Dialogs" data-icon="fa-solid fa-comments" title="Click to expand">
                        <i class="fa-solid fa-comments"></i> Example Dialogs
                        <span class="browse-section-inline-toggle" title="Toggle inline"><i class="fa-solid fa-chevron-down"></i></span>
                    </h3>
                    <div id="jannyCharExamples" class="scrolling-text"></div>
                </div>

                <!-- First Message -->
                <div class="browse-char-section" id="jannyCharFirstMsgSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="jannyCharFirstMsg" data-label="First Message" data-icon="fa-solid fa-message" title="Click to expand">
                        <i class="fa-solid fa-message"></i> First Message
                    </h3>
                    <div id="jannyCharFirstMsg" class="scrolling-text first-message-preview"></div>
                </div>
            </div>
        </div>
    </div>`;
    }

    // ── Lifecycle ───────────────────────────────────────────

    _getImageGridIds() { return ['jannyGrid']; }

    canLoadMore() { return jannyHasMore && !jannyIsLoading; }

    loadMore() {
        jannyCurrentPage++;
        loadCharacters(true);
    }

    init() {
        super.init();
        this.buildLocalLibraryLookup();
        initJannyView();
        const grid = document.getElementById('jannyGrid');
        if (grid) this.observeImages(grid);
        // No initial load here: init() runs before applyDefaults(), so activate() issues it.
    }

    getSearchInputId(mode) {
        return mode === 'character' ? 'jannySearchInput' : null;
    }

    applyDefaults(defaults) {
        const next = { ...jannySearch };
        if (defaults.sort) next.sort = defaults.sort;
        if (defaults.hideOwned) next.hideOwned = true;
        if (defaults.hidePossible) next.hidePossible = true;
        jannySearch = normalizeJannyState(next).state;
    }

    activate(container, options = {}) {
        if (options.domRecreated) {
            // a fresh visit: the search starts over, NSFW as last chosen (sticky Features land after this)
            jannySearch = normalizeJannyState({ content: getSetting('jannyNsfw') === true ? 'all' : 'sfw' }).state;
            jannyFacets = null;
            jannyCharacters = [];
            jannyCurrentPage = 1;
            jannyHasMore = true;
            jannyIsLoading = false;
            jannyGridRenderedCount = 0;
        }
        const wasInitialized = this._initialized;
        super.activate(container, options);

        if (wasInitialized && this._initialized && !options.domRecreated) {
            delegatesInitialized = true;
            this.buildLocalLibraryLookup();
            this.reconnectImageObserver();
        }

        // Test for real cards, not child nodes: an aborted load leaves skeletons.
        const grid = document.getElementById('jannyGrid');
        const painted = !!grid?.querySelector('.browse-card');
        if (jannyCharacters.length === 0) {
            loadCharacters(false);
        } else if (!painted) {
            jannyGridRenderedCount = 0;
            renderGrid(jannyCharacters, false);
        }

        // Browsing itself rides MeiliSearch (CORS-open), but opening any card needs the
        // Cloudflare-gated page fetch. Clear it now, while the user is still scanning the grid,
        // so the first card they open does not sit through a refresh. Probe-first, so a valid
        // clearance costs one request and no tab; fire-and-forget so activation never blocks.
        warmJanitorClearance(`${JANNY_SITE_BASE}/characters/`).catch(() => {});
    }

    // ── Library Lookup (BrowseView contract) ────────────────

    refreshInLibraryBadges() {
        super.refreshInLibraryBadges(card => {
            const id = card.dataset.jannyId;
            const name = card.querySelector('.browse-card-name')?.textContent || '';
            const creatorUsername = card.querySelector('.browse-card-creator-link')?.textContent || '';
            return isCharInLocalLibrary({ id, name, creatorUsername });
        });
    }

    deactivate() {
        jannyDetailFetchToken++;
        delegatesInitialized = false;
        super.deactivate();
        this.disconnectImageObserver();
    }
}

const jannyBrowseView = new JannyBrowseView(null);

// Expose for library.js to call from viewOnProvider (linked character preview)
window.openJannyCharPreview = function(hit) {
    openPreviewModal(hit);
};

export default jannyBrowseView;
