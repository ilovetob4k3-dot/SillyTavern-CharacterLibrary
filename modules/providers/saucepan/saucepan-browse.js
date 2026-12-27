// SaucepanBrowseView -- standalone Saucepan (saucepan.ai) browse/search UI for
// the Online tab. Single-source provider:
//   - Search, sort and every filter on the shared filter sheet (saucepan-sheet.js for its
//     sections and rows, saucepan-filter-state.js for the state and the request body)
//   - Creator browsing via companions-of-user (client-side pagination)
//   - Native definition extraction (Bearer token) in the preview modal
//
// All Saucepan network calls go through cl-helper's saucepan-proxy (see
// saucepan-api.js). A Bearer token is required for search/browse AND native
// definition extraction (anonymous search 403s).

import { BrowseView } from '../browse-view.js';
import {
    SAUCEPAN_SORT_OPTIONS, SAUCEPAN_SORTS, SAUCEPAN_FEATURE_KEYS, SAUCEPAN_LEGACY_SORTS,
    normalizeSaucepanState, saucepanSearchBody, saucepanChips,
} from './saucepan-filter-state.js';
import { saucepanSheetSpec } from './saucepan-sheet.js';
import { SAUCEPAN_CW_TAGS } from './saucepan-tag-list.js';
import { readFeatures, writeFeatures } from '../saved-browse-state.js';
import { createPolicyLookup, filterPolicyHits, isOwnHit } from './saucepan-policy.js';
import CoreAPI from '../../core-api.js';
import {
    IMG_PLACEHOLDER,
    formatNumber,
    BROWSE_PURIFY_CONFIG,
    skeletonLines,
    deferRender,
    deferCall,
    isMobileMode,
    finishBrowseImport,
    renderBrowseError,
    buildProviderNotice,
} from '../provider-utils.js';
import {
    searchSaucepan,
    fetchSaucepanCompanionsOfUser,
    fetchSaucepanCompanion,
    fetchSaucepanCompanionPolicy,
    fetchSaucepanMe,
    fetchSaucepanFandoms,
    fetchSaucepanV2Card,
    hasSaucepanToken,
    resolveSaucepanImageUrl,
    saucepanCdnUrl,
    SAUCEPAN_IMG_FULL,
    hitFromCompanion,
    saucepanCompanionUrl,
    assembleSaucepanProfileDescription,
    parseCaptureLink,
    capturePolicyHint,
} from './saucepan-api.js';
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
// STATE
// ========================================

let saucepanCharacters = [];
let saucepanHasMore = true;
let saucepanIsLoading = false;
let saucepanLoadToken = 0;
let saucepanSelectedChar = null;
let saucepanGridRenderedCount = 0;
let saucepanAutoTopUps = 0;   // chained top-up fetches since the last user-initiated load
let saucepanTopUpVisible = 0; // visible cards accumulated across those chained fetches

// Browse mode: 'recent' (default search/sort) or 'creator'
let saucepanBrowseMode = 'recent';

// Search-mode pagination (page-based)
let saucepanCurrentPage = 1;
let saucepanTotalPages = 0;

// Creator-mode pagination (offset into a cached full list)
let saucepanCurrentOffset = 0;
let saucepanCreatorHandle = '';
let saucepanCreatorName = '';
let _saucepanCreatorFullList = [];
let saucepanCreatorSortMode = 'chat_count';

// The search and every filter: one state (saucepan-filter-state.js). Spicy and Content warnings are
// also kept in the saucepanNsfw / saucepanHideExtreme settings, which stay their home between visits.
let saucepanState = normalizeSaucepanState({}).state;
let saucepanDiscoveredTags = new Set(); // slugs harvested from result rows
let saucepanLastTotal = null; // how many companions the search that ran has, for the result line
let saucepanLastTotalAbout = false; // that number is Saucepan's whole-pages total, not an exact count
// Filters applied in the browser: changing only these re-shows the grid without asking Saucepan.
const CLIENT_KEYS = ['hideOwned', 'hidePossible', 'customProvidersOnly'];
// the chips a creator's list applies (CL's own filters, and Spicy, which is CL's there too)
const CREATOR_STRIP_CHIPS = [...CLIENT_KEYS, 'nsfw'];

// Policy answers persist per browser (a cache, not user data, so it stays out of settings.json).
const POLICY_CACHE_KEY = 'clSaucepanPolicyCache';
const policyLookup = createPolicyLookup({
    fetchProfile: (id) => fetchSaucepanCompanionPolicy(id),
    store: {
        get: () => { try { return JSON.parse(localStorage.getItem(POLICY_CACHE_KEY) || 'null'); } catch { return null; } },
        set: (v) => { try { localStorage.setItem(POLICY_CACHE_KEY, JSON.stringify(v)); } catch { /* full or private */ } },
    },
});
let policyJob = null;
// The signed-in user: undefined until asked (nothing is hidden before then), null when unknown.
let saucepanMe = undefined;
let saucepanMePending = null;

/** Whether there is a Saucepan session: Creators (followed / not followed) needs one. */
const signedIn = () => !!saucepanMe?.id;

/** Asks cl-helper who is signed in, unless a user is known already (a sign-in later in the session shows up). */
function ensureSaucepanMe() {
    if (signedIn() || saucepanMePending) return;
    saucepanMePending = fetchSaucepanMe().then((me) => {
        saucepanMePending = null;
        if (!me && saucepanMe !== undefined) return;
        const gained = !!me && !signedIn();
        saucepanMe = me || null;
        if (!gained) return;
        view?.refreshFilterSheet();
        // your own companions never drop out of "Custom providers allowed"
        if (saucepanState.customProvidersOnly && delegatesInitialized) renderGrid(saucepanCharacters, false);
    });
}

function cancelPolicyChecks() {
    policyJob?.cancel();
    policyJob = null;
    document.getElementById('saucepanPolicyNote')?.classList.add('hidden');
}

/** Hide cards whose creator doesn't allow custom providers; look up the ones still unknown. */
function checkCustomProviderPolicies() {
    cancelPolicyChecks();
    const note = document.getElementById('saucepanPolicyNote');
    if (!saucepanState.customProvidersOnly) return;
    const grid = document.getElementById('saucepanGrid');
    if (!grid) return;
    // Who "you" are first, so your own companions never drop out. Asked lazily (cl-helper's API
    // binding isn't ready at module load); the full re-render then applies cached answers too.
    if (saucepanMe === undefined) {
        note?.classList.remove('hidden');
        const started = policyJob = { cancelled: false, cancel() { this.cancelled = true; } };
        fetchSaucepanMe().then(me => {
            if (started.cancelled || policyJob !== started) return;
            policyJob = null;
            saucepanMe = me || null;
            renderGrid(saucepanCharacters, false);
        });
        return;
    }
    const pending = policyLookup.pending([...grid.querySelectorAll('[data-saucepan-id]')].map(el => el.dataset.saucepanId));
    if (!pending.length) { maybeTopUpAfterPolicy(); return; }
    note?.classList.remove('hidden');
    const job = policyLookup.check(pending, (id, answer) => {
        if (answer !== 'no') return;
        const card = grid.querySelector(`[data-saucepan-id="${CSS.escape(id)}"]`);
        const hit = saucepanCharacters.find(c => getCharId(c) === id);
        if (card && !isOwnHit(hit, saucepanMe)) {
            card.remove();
            // The next append slices the filtered list by this count, and this card is now filtered out.
            saucepanGridRenderedCount = Math.max(0, saucepanGridRenderedCount - 1);
        }
    });
    policyJob = job;
    job.done.then(() => {
        if (policyJob !== job) return;
        policyJob = null;
        note?.classList.add('hidden');
        maybeTopUpAfterPolicy();
    });
}

/** Lookups can thin a page after it rendered, so top up within the usual chained-fetch limit. */
function maybeTopUpAfterPolicy() {
    const grid = document.getElementById('saucepanGrid');
    if (!grid || !saucepanState.customProvidersOnly || saucepanIsLoading || !saucepanHasMore) return;
    if (grid.querySelectorAll('[data-saucepan-id]').length >= PAGE_SIZE || saucepanAutoTopUps >= 3) return;
    saucepanAutoTopUps++;
    view._setScrollIndicator?.('loading');
    if (saucepanBrowseMode === 'creator') saucepanCurrentOffset += PAGE_SIZE;
    else saucepanCurrentPage++;
    loadCharacters(true);
}

// Fandoms (franchise / source material, a Saucepan dimension distinct from tags, from /api/v1/fandoms).
let _saucepanFandomList = null; // cached fandom vocabulary

// Preview modal detail-fetch coordination
let saucepanDetailFetchToken = 0;
let saucepanDetailFetchPromise = null;

let view; // module-scoped BrowseView instance reference (set once in constructor)

const PAGE_SIZE = 80;

// ========================================
// FIELD HELPERS
// (normalized Saucepan hits use snake_case; handle a couple aliases)
// ========================================

function getCharId(hit) {
    return hit?.character_id || hit?.id || '';
}

function getCreatorName(hit) {
    return hit?.creator_name || hit?.creatorName || '';
}

function getChatCount(hit) {
    return parseInt(hit?.chat_count ?? hit?.chatCount, 10) || 0;
}

function getMsgCount(hit) {
    return parseInt(hit?.message_count ?? hit?.messageCount, 10) || 0;
}

function getFavCount(hit) {
    return parseInt(hit?.favorite_count ?? hit?.favoriteCount, 10) || 0;
}

function getTotalTokens(hit) {
    return parseInt(hit?.totalTokens ?? hit?.card_token_count, 10) || 0;
}

function getCreatedDate(hit) {
    const raw = hit?.createdAt || hit?.created_at || hit?.posted_at;
    return raw ? new Date(raw).toLocaleDateString() : '';
}

function isNsfw(hit) {
    return !!(hit?.isNsfw || hit?.is_nsfw || hit?.sus);
}

function getAvatar(hit) {
    return hit?.avatar || '/img/ai4.png';
}

// ========================================
// LOCAL LIBRARY LOOKUP
// ========================================

function isCharInLocalLibrary(hit) {
    const id = getCharId(hit);
    if (id && view._lookup.byProviderId.has(String(id))) return true;

    const name = (hit.name || '').toLowerCase().trim();
    const creator = getCreatorName(hit).toLowerCase().trim();
    if (name && creator && view._lookup.byNameAndCreator.has(`${name}|${creator}`)) return true;

    return false;
}

function isCharPossibleMatchObj(c) {
    if (isCharInLocalLibrary(c)) return false;
    return view.isCharPossibleMatch(c.name || '', getCreatorName(c));
}

// ========================================
// TAGS AND FANDOMS
// (the sheet's rows: saucepan-sheet.js; Saucepan's full tag list: saucepan-tag-list.js)
// ========================================

function formatSaucepanTag(slug) {
    return String(slug).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

let _saucepanFandomFetch = null; // in-flight promise, coalesces concurrent calls
let _saucepanFandomsAsked = false; // the sheet asks at most once per opening (reset by openFilterSheet)

/**
 * The sheet's ask for the fandom list while it has none: once per opening, so an empty or failed
 * answer (cl-helper down, a 403, no enabled fandoms) is not asked for again on every redraw.
 * The sheet is redrawn only when a list arrived.
 */
function askForFandomsOnce() {
    if (_saucepanFandomsAsked) return;
    _saucepanFandomsAsked = true;
    ensureSaucepanFandomsLoaded().then(() => {
        if (_saucepanFandomList) view?.refreshFilterSheet();
    });
}

async function ensureSaucepanFandomsLoaded() {
    if (Array.isArray(_saucepanFandomList) && _saucepanFandomList.length > 0) return;
    if (!_saucepanFandomFetch) {
        _saucepanFandomFetch = (async () => {
            try {
                const list = await fetchSaucepanFandoms(); // returns [] on failure
                _saucepanFandomList = Array.isArray(list) && list.length > 0 ? list : null;
            } finally {
                _saucepanFandomFetch = null; // empty/failed -> next call retries
            }
        })();
    }
    await _saucepanFandomFetch;
}

// ========================================
// CREATOR SORT (the creator banner's own select)
// ========================================

const CREATOR_SORT_OPTIONS = [
    { value: 'chat_count', label: '💬 Most Messages' },
    { value: 'newest', label: '🆕 Newest' },
    { value: 'oldest', label: '🕐 Oldest' },
];

function sortCreatorResults(list, mode) {
    if (mode === 'chat_count') {
        list.sort((a, b) => getMsgCount(b) - getMsgCount(a) || getChatCount(b) - getChatCount(a));
    } else if (mode === 'newest') {
        list.sort((a, b) => new Date(b.createdAt || b.created_at || 0) - new Date(a.createdAt || a.created_at || 0));
    } else if (mode === 'oldest') {
        list.sort((a, b) => new Date(a.createdAt || a.created_at || 0) - new Date(b.createdAt || b.created_at || 0));
    }
}

// ========================================
// CARD RENDERING
// ========================================

function createSaucepanCard(hit) {
    const name = hit.name || 'Unknown';
    // Grid stays site-faithful (listing titles); the clean name feeds the local-match check.
    const label = hit.display_name || name;
    const desc = (hit.description || '').trim();
    const avatarUrl = getAvatar(hit);
    const charId = getCharId(hit);
    const creatorName = getCreatorName(hit);
    const inLibrary = isCharInLocalLibrary(hit);
    const possibleTier = inLibrary ? null : view.getPossibleMatchTier(name, creatorName);
    const possibleMatch = !!possibleTier?.show;

    const tags = (Array.isArray(hit.tags) ? hit.tags : []).slice(0, 3).map(formatSaucepanTag);

    const badges = [];
    if (inLibrary) {
        badges.push('<span class="browse-feature-badge in-library" title="In Your Library"><i class="fa-solid fa-check"></i></span>');
    } else if (possibleMatch) {
        badges.push(`<span class="browse-feature-badge possible-library pl-${possibleTier.tier}" title="${possibleTier.tooltip}"><i class="fa-solid fa-check"></i></span>`);
    }

    const nsfwBadge = isNsfw(hit) ? '<span class="browse-nsfw-badge">NSFW</span>' : '';

    const createdDate = getCreatedDate(hit);
    const dateInfo = createdDate ? `<span class="browse-card-date"><i class="fa-solid fa-clock"></i> ${createdDate}</span>` : '';

    const chatCount = getChatCount(hit);
    const msgCount = getMsgCount(hit);
    const favCount = getFavCount(hit);
    const totalTokens = getTotalTokens(hit);

    let statsHtml = '';
    if (chatCount || msgCount || favCount) {
        statsHtml = `<span class="browse-card-stat" title="Chats"><i class="fa-solid fa-comments"></i> ${formatNumber(chatCount)}</span>`;
        if (favCount) {
            statsHtml += `<span class="browse-card-stat" title="Favorites"><i class="fa-solid fa-heart"></i> ${formatNumber(favCount)}</span>`;
        } else {
            statsHtml += `<span class="browse-card-stat" title="Messages"><i class="fa-solid fa-envelope"></i> ${formatNumber(msgCount)}</span>`;
        }
    } else if (totalTokens) {
        statsHtml = `<span class="browse-card-stat" title="Total Tokens"><i class="fa-solid fa-text-width"></i> ${formatNumber(totalTokens)}</span>`;
    }

    const cardClass = inLibrary ? 'browse-card in-library' : possibleMatch ? 'browse-card possible-library' : 'browse-card';

    return `
        <div class="${cardClass}" data-saucepan-id="${escapeHtml(String(charId))}" ${desc ? `title="${escapeHtml(desc)}"` : ''}>
            <div class="browse-card-image">
                <img data-src="${escapeHtml(avatarUrl)}" src="${IMG_PLACEHOLDER}" alt="${escapeHtml(label)}" decoding="async" fetchpriority="low" onerror="this.dataset.failed='1';this.src='/img/ai4.png'">
                ${nsfwBadge}
                ${badges.length > 0 ? `<div class="browse-feature-badges">${badges.join('')}</div>` : ''}
            </div>
            <div class="browse-card-body">
                <div class="browse-card-name">${escapeHtml(label)}</div>
                ${creatorName ? `<span class="browse-card-creator-link" data-author="${escapeHtml(creatorName)}" title="Click to see all characters by ${escapeHtml(creatorName)}">${escapeHtml(creatorName)}</span>` : ''}
                <div class="browse-card-tags">
                    ${tags.map(t => `<span class="browse-card-tag" title="${escapeHtml(t)}">${escapeHtml(t)}</span>`).join('')}
                </div>
            </div>
            <div class="browse-card-footer">
                ${statsHtml}
                ${dateInfo}
            </div>
        </div>
    `;
}

// ========================================
// GRID RENDERING
// ========================================

function observeNewCards() {
    const grid = document.getElementById('saucepanGrid');
    if (grid) view.observeImages(grid);
}

function updateLoadMore() {
    view.updateLoadMoreVisibility('saucepanLoadMore', saucepanHasMore, saucepanCharacters.length > 0);
}

function renderGrid(characters, append = false) {
    const grid = document.getElementById('saucepanGrid');
    if (!grid) return;

    if (!append) {
        grid.innerHTML = '';
        saucepanGridRenderedCount = 0;
    }

    let filtered = saucepanState.nsfw ? characters : characters.filter(c => !isNsfw(c));

    if (saucepanState.hideOwned) {
        filtered = filtered.filter(c => !isCharInLocalLibrary(c));
    }
    if (saucepanState.hidePossible) {
        filtered = filtered.filter(c => !isCharPossibleMatchObj(c));
    }
    if (saucepanState.customProvidersOnly) {
        filtered = filterPolicyHits(filtered, { known: (id) => policyLookup.known(id), me: saucepanMe });
    }

    // Client-side: persistent exclude tags from settings
    const persistentExclude = getProviderExcludeTags('saucepan');
    if (persistentExclude.length > 0) {
        const lowerExclude = persistentExclude.map(t => t.toLowerCase());
        filtered = filtered.filter(c => {
            const names = (Array.isArray(c.tags) ? c.tags : []).map(n => String(n).toLowerCase());
            return !lowerExclude.some(et => names.includes(et));
        });
    }

    const startIdx = append ? saucepanGridRenderedCount : 0;
    const html = filtered.slice(startIdx).map(c => createSaucepanCard(c)).join('');
    grid.insertAdjacentHTML('beforeend', html);
    saucepanGridRenderedCount = filtered.length;

    observeNewCards();
    updateLoadMore();
    checkCustomProviderPolicies();
}

// ========================================
// LOAD CHARACTERS
// ========================================

async function loadCharacters(append = false) {
    if (append && saucepanIsLoading) return;
    const thisToken = ++saucepanLoadToken;
    saucepanIsLoading = true;
    // A user-initiated load starts a fresh top-up budget, and the old page's lookups stop.
    if (!append) { saucepanAutoTopUps = 0; saucepanTopUpVisible = 0; cancelPolicyChecks(); }
    let visibleNew = Infinity; // error paths must never trigger the top-up chain

    const grid = document.getElementById('saucepanGrid');
    const loadMoreBtn = document.getElementById('saucepanLoadMoreBtn');

    if (!append && grid) {
        renderSkeletonGrid(grid);
    }

    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
    }

    try {
        let list = [];
        let total = 0;

        if (saucepanBrowseMode === 'creator' && saucepanCreatorHandle) {
            // The companions-of-user endpoint returns the full author list in
            // one shot. Fetch once on the initial load, then paginate
            // client-side.
            if (!append) {
                saucepanCurrentOffset = 0;
                let full = _saucepanCreatorFullList;
                if (!full || full.length === 0) {
                    const data = await fetchSaucepanCompanionsOfUser(saucepanCreatorHandle);
                    full = data?.characters || [];
                } else {
                    full = full.slice();
                }
                sortCreatorResults(full, saucepanCreatorSortMode);
                _saucepanCreatorFullList = full;
                list = full.slice(0, PAGE_SIZE);
                total = full.length;
            } else {
                list = (_saucepanCreatorFullList || []).slice(
                    saucepanCharacters.length,
                    saucepanCharacters.length + PAGE_SIZE,
                );
                total = (_saucepanCreatorFullList || []).length;
            }
        } else {
            if (!append) saucepanCurrentPage = 1;
            const persistentExclude = getProviderExcludeTags('saucepan') || [];
            // without a session there is no one to follow: never send a creators filter then
            const state = signedIn() ? saucepanState : { ...saucepanState, creators: 'all' };
            const data = await searchSaucepan({
                body: saucepanSearchBody(state, {
                    limit: PAGE_SIZE,
                    offset: (saucepanCurrentPage - 1) * PAGE_SIZE,
                    persistentExclude,
                }),
            });
            list = data?.characters || [];
            total = data?.totalCount || 0;
            saucepanTotalPages = data?.totalPages || 0;
            // Harvest tag slugs from results so the picker grows with what users see
            for (const c of list) {
                const cTags = Array.isArray(c.tags) ? c.tags : [];
                for (const t of cTags) {
                    if (typeof t === 'string' && t) saucepanDiscoveredTags.add(t);
                }
            }
        }

        if (thisToken !== saucepanLoadToken) return;
        if (!delegatesInitialized) return;

        if (!append) {
            // Saucepan's total_count comes in whole pages (pages x limit), so it is "about" that many.
            // A first page that is not full is the whole result, and the creator list comes whole.
            const whole = saucepanBrowseMode === 'creator' || list.length < PAGE_SIZE;
            saucepanLastTotal = whole && saucepanBrowseMode !== 'creator' ? list.length : total;
            saucepanLastTotalAbout = !whole && total > 0 && (total % PAGE_SIZE === 0 || total % 24 === 0);
            refreshResultLine();
        }

        if (append) {
            const existingIds = new Set(saucepanCharacters.map(c => getCharId(c)));
            saucepanCharacters = saucepanCharacters.concat(list.filter(c => {
                const id = getCharId(c);
                return !id || !existingIds.has(id);
            }));
        } else {
            saucepanCharacters = list;
        }

        if (saucepanBrowseMode === 'creator') {
            saucepanHasMore = (saucepanCurrentOffset + PAGE_SIZE) < total;
        } else {
            saucepanHasMore = saucepanCurrentPage < saucepanTotalPages;
        }

        const renderedBefore = append ? saucepanGridRenderedCount : 0;
        renderGrid(saucepanCharacters, append);
        visibleNew = saucepanGridRenderedCount - renderedBefore;

        // Rendered count, not fetched count: client filters (NSFW, hide-owned, excludes) can
        // empty a full page. Only claim "none" once there is nothing left to scroll for.
        if (!append && grid && saucepanGridRenderedCount === 0 && !saucepanHasMore) {
            const emptyMsg = saucepanBrowseMode === 'creator'
                ? 'No characters found for this creator'
                : 'No characters found';
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; padding: 40px; text-align: center; color: var(--text-muted);">
                    <i class="fa-solid fa-bowl-food" style="font-size: 2rem; opacity: 0.5;"></i>
                    <p style="margin-top: 12px;">${emptyMsg}</p>
                </div>
            `;
        }

        debugLog('[SaucepanBrowse] Loaded', list.length, 'characters, total', total, 'mode:', saucepanBrowseMode);
    } catch (err) {
        if (thisToken !== saucepanLoadToken) return;
        console.error('[SaucepanBrowse] Load error:', err);
        showToast(`Saucepan load failed: ${err.message}`, 'error');
        if (!append) {
            saucepanLastTotal = null;
            refreshResultLine();
        }
        if (!append && grid) {
            renderBrowseError(grid, {
                provider: 'saucepan',
                error: err,
                view: `browse/${saucepanBrowseMode}`,
                flags: { token: hasSaucepanToken(), nsfw: saucepanState.nsfw, hideExtreme: !saucepanState.contentWarnings },
                retry: () => loadCharacters(false),
            });
        }
    } finally {
        if (thisToken === saucepanLoadToken) {
            saucepanIsLoading = false;
            if (loadMoreBtn) {
                loadMoreBtn.disabled = false;
                loadMoreBtn.innerHTML = '<i class="fa-solid fa-plus"></i> Load More';
            }
        }
    }

    // Client filters can shrink a page to a sliver, so top up until a full visible page lands. Runs
    // after the finally: saucepanIsLoading must be cleared or the chained fetch bails on its guard.
    if (Number.isFinite(visibleNew) && thisToken === saucepanLoadToken && delegatesInitialized
        && saucepanHasMore && (append || saucepanCharacters.length > 0)) {
        saucepanTopUpVisible += visibleNew;
        if (saucepanTopUpVisible < PAGE_SIZE && saucepanAutoTopUps < 3) {
            saucepanAutoTopUps++;
            // Chained fetches bypass the scroll trigger, so drive the loading bar ourselves
            view._setScrollIndicator?.('loading');
            if (saucepanBrowseMode === 'creator') saucepanCurrentOffset += PAGE_SIZE;
            else saucepanCurrentPage++;
            loadCharacters(true);
        }
    }
}

// ========================================
// CREATOR BROWSING
// ========================================

function browseCreator(handle, opts = {}) {
    handle = (handle || '').trim();
    if (!handle) return;
    saucepanBrowseMode = 'creator';
    saucepanCreatorHandle = handle;
    saucepanCreatorName = opts.name || handle;
    _saucepanCreatorFullList = [];
    saucepanCurrentOffset = 0;
    saucepanCharacters = [];
    saucepanHasMore = true;
    saucepanGridRenderedCount = 0;

    const banner = document.getElementById('saucepanCreatorBanner');
    const bannerName = document.getElementById('saucepanCreatorBannerName');
    if (banner && bannerName) {
        bannerName.textContent = saucepanCreatorName;
        banner.classList.remove('hidden');
        window.pushOverlayGuard?.();
    }

    // Creator Downloads reads this off the view to know whose catalogue to bulk-fetch.
    view._cdRef = { handle, name: saucepanCreatorName };
    view?.refreshSheetTop?.();   // the strip shows what the creator list applies

    saucepanCreatorSortMode = 'chat_count';
    const creatorSortEl = document.getElementById('saucepanCreatorSortSelect');
    if (creatorSortEl) { creatorSortEl.value = 'chat_count'; creatorSortEl._customSelect?.refresh?.(); }

    loadCharacters(false);
}

function clearCreatorFilter() {
    saucepanBrowseMode = 'recent';
    saucepanCreatorHandle = '';
    saucepanCreatorName = '';
    _saucepanCreatorFullList = [];
    saucepanCharacters = [];
    saucepanCurrentOffset = 0;
    saucepanCurrentPage = 1;
    saucepanHasMore = true;
    saucepanGridRenderedCount = 0;

    const banner = document.getElementById('saucepanCreatorBanner');
    if (banner) banner.classList.add('hidden');
    view?.refreshSheetTop?.();

    loadCharacters(false);
}

// ========================================
// THE STATE: SAVED SEARCHES, STICKY FEATURES AND THE SHEET
// ========================================

function getSaucepanFilterState() {
    return normalizeSaucepanState(saucepanState).state;
}

const settingsStore = { get: (k) => getSetting(k), set: (k, v) => setSetting(k, v) };

/**
 * Spicy is a stored Feature too; the saucepanNsfw setting decides. Before the Features are applied on
 * activate, a stored Spicy that is missing (first run) or disagrees is written from the setting.
 */
function alignSpicyFeature(providerId) {
    const features = readFeatures(settingsStore, providerId);
    const nsfw = getSetting('saucepanNsfw') === true;
    if (features.nsfw !== nsfw) writeFeatures(settingsStore, providerId, { ...features, nsfw });
}

/** Settings > Online kept an older default sort: rewrite it once, so Settings shows it, not "Auto". */
function migrateLegacyDefaultSort(providerId) {
    const all = getSetting('providerDefaults');
    const mine = all?.[providerId];
    const sort = SAUCEPAN_LEGACY_SORTS[mine?.sort];
    if (sort) setSetting('providerDefaults', { ...all, [providerId]: { ...mine, sort } });
}

/** Spicy and Content warnings as their settings hold them (their home between visits). */
function contentSettings() {
    return { nsfw: getSetting('saucepanNsfw') === true, contentWarnings: getSetting('saucepanHideExtreme') !== true };
}

function storeContentSettings(state) {
    if ((getSetting('saucepanNsfw') === true) !== state.nsfw) setSetting('saucepanNsfw', state.nsfw);
    const hideExtreme = !state.contentWarnings;
    if ((getSetting('saucepanHideExtreme') === true) !== hideExtreme) setSetting('saucepanHideExtreme', hideExtreme);
}

/** The inline search box and the Filters button's count follow the state. */
function syncToolbar() {
    const input = document.getElementById('saucepanSearchInput');
    if (input && input.value.trim() !== saucepanState.query) input.value = saucepanState.query;
    document.getElementById('saucepanClearSearchBtn')?.classList.toggle('hidden', !saucepanState.query);
    const label = document.getElementById('saucepanFiltersBtnLabel');
    if (label) {
        const count = saucepanChips(saucepanState).length;
        label.textContent = count > 0 ? `Filters (${count})` : 'Filters';
    }
}

/** "N companions" from Saucepan's total for the search that ran, and the saved search it came from. */
function refreshResultLine() {
    const el = document.getElementById('saucepanResultLine');
    if (!el) return;
    const n = saucepanLastTotal;
    if (n == null) {
        el.textContent = '';
        return;
    }
    // Saucepan counts before CL's own filters (and the creator list before Spicy), so with any of
    // them on the line says the count is Saucepan's
    const hiding = n > 0 && (saucepanState.hideOwned || saucepanState.hidePossible || saucepanState.customProvidersOnly
        || (getProviderExcludeTags('saucepan') || []).length > 0 || (saucepanBrowseMode === 'creator' && !saucepanState.nsfw));
    const count = `${saucepanLastTotalAbout ? 'about ' : ''}${Number(n).toLocaleString('en-US')} companion${n === 1 ? '' : 's'}`;
    const text = n === 0 ? 'No companions' : `${count}${hiding ? ' on Saucepan · your filters hide some here' : ''}`;
    const saved = view?._activeSaved && !view._isEdited?.() ? ` · from “${view._activeSaved}”` : '';
    el.textContent = text + saved;
}

// A saved search from the first release kept "Hide extreme content" (13 tags); the Content
// warnings switch that replaced it hides Saucepan's whole list. Said once a session.
let saidWiderWarnings = false;
function noteWiderWarnings(raw) {
    if (saidWiderWarnings || raw?.hideExtreme !== true) return;
    saidWiderWarnings = true;
    showToast(`This search hid "extreme content". Content warnings off now hides Saucepan's whole list of ${SAUCEPAN_CW_TAGS.length} warning tags (it was 13). Save the search again to keep it as it is now.`, 'info', 8000);
}

/** Runs the state that replaced `prev`: browser-side filters alone re-show the grid, anything else searches. */
function runChanged(prev, next) {
    // the creator list comes whole, without Saucepan's Spicy filter: it is applied here
    const clientKeys = saucepanBrowseMode === 'creator' ? [...CLIENT_KEYS, 'nsfw'] : CLIENT_KEYS;
    const changed = Object.keys(next).filter(k => JSON.stringify(prev[k]) !== JSON.stringify(next[k]));
    if (changed.length && changed.every(k => clientKeys.includes(k))) {
        if (next.customProvidersOnly && !prev.customProvidersOnly) saucepanAutoTopUps = 0;
        renderGrid(saucepanCharacters, false);
        return;
    }
    if (saucepanBrowseMode === 'creator') {
        // clearCreatorFilter loads the page itself
        clearCreatorFilter();
    } else {
        saucepanCurrentPage = 1;
        loadCharacters(false);
    }
}

// Bumped by every apply, so a wait for the sign-in lookup that a later apply replaced does nothing.
let creatorsGate = 0;

/** Settles once CL knows whether someone is signed in (asking again after a failed lookup). */
function whenSignInKnown() {
    ensureSaucepanMe();
    return saucepanMePending || Promise.resolve();
}

/** @returns {string[]} what could not be applied */
function applySaucepanFilterState(raw, { run = false } = {}) {
    noteWiderWarnings(raw);
    const { state, dropped } = normalizeSaucepanState(raw);
    const prev = saucepanState;
    saucepanState = state;
    storeContentSettings(state);
    syncToolbar();
    const gate = ++creatorsGate;
    if (state.creators !== 'all' && !signedIn()) {
        // Followed / not followed needs a Saucepan session, but a saved search can run before the
        // sign-in lookup has answered (or after one failed). Keep the filter, search once it is
        // known, and drop it (saying so) only if there really is no session.
        whenSignInKnown().then(() => {
            if (gate !== creatorsGate) return;
            if (!signedIn() && saucepanState.creators !== 'all') {
                saucepanState = { ...saucepanState, creators: 'all' };
                syncToolbar();
                view?.refreshSheetTop?.();
                showToast("Couldn't apply: creators (sign in to Saucepan to filter by followed creators)", 'warning', 5000);
            }
            if (run) runChanged(prev, saucepanState);
        });
        return dropped;
    }
    if (run) runChanged(prev, state);
    return dropped;
}

// ========================================
// SEARCH
// ========================================

/** The inline search box's words (desktop toolbar, and the phone's search overlay through it). */
function searchFor(query) {
    saucepanState = { ...saucepanState, query };
    syncToolbar();
    view?.refreshSheetTop();
    if (saucepanBrowseMode === 'creator') {
        clearCreatorFilter();
    } else {
        saucepanCurrentPage = 1;
        loadCharacters(false);
    }
}

function doSearch() {
    const input = document.getElementById('saucepanSearchInput');
    const val = (input?.value || '').trim();
    if (!val) {
        if (saucepanState.query) searchFor('');
        return;
    }

    // saucepan.ai URL -> companion preview or creator browse
    try {
        const url = new URL(val.startsWith('http') ? val : `https://${val}`);
        if (/^(www\.)?saucepan\.ai$/i.test(url.hostname)) {
            const charMatch = url.pathname.match(/\/companion\/([a-f0-9-]{36})/i);
            if (charMatch) {
                fetchCompanionAndOpenPreview(charMatch[1]);
                return;
            }
            // Any other saucepan.ai path: treat the first segment (minus a
            // leading @) as a creator handle.
            const seg = url.pathname.replace(/^\/+/, '').split('/')[0].replace(/^@/, '');
            if (seg && seg !== 'companion') {
                if (saucepanBrowseMode === 'creator') clearCreatorFilter();
                browseCreator(seg);
                return;
            }
        }
    } catch { /* not a URL */ }

    // Plain text search
    searchFor(val);
}

function performCreatorSearch() {
    const input = document.getElementById('saucepanCreatorSearchInput');
    const query = input?.value.trim();
    if (!query) {
        showToast('Enter a Saucepan creator handle or URL', 'warning');
        return;
    }
    input.value = '';

    // Accept a saucepan.ai/@handle URL or a bare @handle / handle.
    let handle = query.replace(/^@/, '');
    const urlMatch = query.match(/saucepan\.ai\/@?([A-Za-z0-9_.-]+)/i);
    if (urlMatch) handle = urlMatch[1];

    browseCreator(handle);
}

async function fetchCompanionAndOpenPreview(companionId) {
    const grid = document.getElementById('saucepanGrid');
    if (grid) renderLoadingState(grid, 'Looking up companion...', 'browse-loading');
    try {
        const companion = await fetchSaucepanCompanion(companionId);
        if (companion) {
            openPreviewModal(hitFromCompanion(companion, companionId));
            // Restore the grid behind the modal.
            renderGrid(saucepanCharacters, false);
        } else {
            showToast('Companion not found on Saucepan', 'warning');
            renderGrid(saucepanCharacters, false);
        }
    } catch (err) {
        showToast(`Lookup failed: ${err.message}`, 'error');
        renderGrid(saucepanCharacters, false);
    }
}

// ========================================
// PREVIEW MODAL
// ========================================

function renderLockedDefBanner() {
    return buildProviderNotice({
        kind: 'locked',
        title: 'Locked Definition',
        message: "This Saucepan companion's definition is not publicly available. Native extraction cannot retrieve the character body, so importing would produce an incomplete card.",
    });
}

function setImportButtonState(state, hit) {
    const btn = document.getElementById('saucepanImportBtn');
    if (!btn) return;
    delete btn.dataset.authNeeded;
    btn.classList.remove('primary', 'secondary', 'warning');
    // Closed and reopened while its import is still stopping: hold the button until it has
    // (importSaucepanCharacter restores the state asked for here).
    if ((state === 'import' || state === 'inLibrary') && hit && saucepanImportsInFlight.has(String(getCharId(hit) || ''))
        && saucepanImportRun === null) {
        btn.dataset.waiting = '1';
        btn.dataset.waitingFor = state;
        btn.disabled = true;
        btn.classList.add('secondary');
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Waiting for the last import...';
        return;
    }
    delete btn.dataset.waiting;
    switch (state) {
        case 'loading':
            btn.disabled = true;
            btn.classList.add('secondary');
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> Loading...';
            break;
        case 'auth':
            btn.disabled = false;
            btn.classList.add('primary');
            btn.dataset.authNeeded = '1';
            btn.innerHTML = '<i class="fa-solid fa-key"></i> Configure Token';
            break;
        case 'unavailable':
            btn.disabled = true;
            btn.classList.add('secondary');
            btn.innerHTML = '<i class="fa-solid fa-ban"></i> Unavailable';
            break;
        case 'inLibrary':
            btn.disabled = false;
            btn.classList.add('secondary');
            btn.innerHTML = '<i class="fa-solid fa-check"></i> In Library';
            break;
        case 'import': {
            btn.disabled = false;
            const possible = view.isCharPossibleMatch(hit?.name || '', getCreatorName(hit));
            if (possible) {
                btn.classList.add('warning');
                btn.innerHTML = '<i class="fa-solid fa-download"></i> Import (Possible Match)';
            } else {
                btn.classList.add('primary');
                btn.innerHTML = '<i class="fa-solid fa-download"></i> Import';
            }
            break;
        }
    }
}

/** Show or hide the preview's tagline line (the short blurb, chub-canon placement). */
function updateSaucepanTagline(blurb, charName) {
    const section = document.getElementById('saucepanCharTaglineSection');
    const el = document.getElementById('saucepanCharTagline');
    if (!section || !el) return;
    const text = (blurb || '').trim();
    if (text) {
        section.style.display = 'block';
        el.innerHTML = CoreAPI.sanitizeTaglineHtml?.(text, charName) || '';
    } else {
        section.style.display = 'none';
        el.innerHTML = '';
    }
}

function openPreviewModal(hit) {
    saucepanBrowseView.offerSaveInPreview(hit);
    saucepanSelectedChar = hit;

    // Ensure modal DOM + listeners exist even when called from outside the
    // Online tab (e.g. in-app preview from the link modal).
    view.injectModals();
    ensureModalEventsAttached();

    const modal = document.getElementById('saucepanCharModal');
    if (!modal) return;
    CoreAPI.resetBrowseSectionCollapseState(modal);

    const charId = getCharId(hit);
    const name = hit.name || 'Unknown';
    const avatarUrl = getAvatar(hit);
    const tags = (Array.isArray(hit.tags) ? hit.tags : []).map(formatSaucepanTag);
    const creatorName = getCreatorName(hit) || 'Unknown';
    const inLibrary = isCharInLocalLibrary(hit);

    // Header
    const avatarImg = document.getElementById('saucepanCharAvatar');
    if (avatarImg) {
        avatarImg.src = avatarUrl;
        // 70px on screen, so src stays small; the viewer opens the full variant.
        if (hit.avatarFull) avatarImg.dataset.full = hit.avatarFull;
        else delete avatarImg.dataset.full;
        avatarImg.onerror = () => { avatarImg.src = '/img/ai4.png'; };
        BrowseView.adjustPortraitPosition(avatarImg);
    }
    const nameEl = document.getElementById('saucepanCharName');
    if (nameEl) nameEl.textContent = hit.display_name || name;
    const creatorEl = document.getElementById('saucepanCharCreator');
    if (creatorEl) creatorEl.textContent = creatorName;

    updateSaucepanTagline(hit.description, name);

    const openBtn = document.getElementById('saucepanOpenInBrowserBtn');
    if (openBtn) {
        openBtn.href = saucepanCompanionUrl(charId);
        openBtn.title = 'Open on Saucepan';
    }

    // Stats
    const chatsEl = document.getElementById('saucepanCharChats');
    const favsEl = document.getElementById('saucepanCharFavorites');
    const tokensEl = document.getElementById('saucepanCharTokens');
    const dateEl = document.getElementById('saucepanCharDate');
    if (chatsEl) chatsEl.textContent = formatNumber(getChatCount(hit));
    if (favsEl) favsEl.textContent = formatNumber(getFavCount(hit));
    if (tokensEl) tokensEl.textContent = formatNumber(getTotalTokens(hit));
    if (dateEl) dateEl.textContent = getCreatedDate(hit) || 'Unknown';

    // Tags
    const tagsEl = document.getElementById('saucepanCharTags');
    if (tagsEl) tagsEl.innerHTML = tags.map(t => `<span class="browse-tag">${escapeHtml(t)}</span>`).join('');

    // Creator notes skeleton
    const creatorNotesSection = document.getElementById('saucepanCharCreatorNotesSection');
    const creatorNotesEl = document.getElementById('saucepanCharCreatorNotes');
    if (creatorNotesSection && creatorNotesEl) {
        cleanupCreatorNotesContainer(creatorNotesEl);
        creatorNotesSection.style.display = 'block';
        creatorNotesEl.innerHTML = skeletonLines(2);
    }

    // Definition sections hidden until the fetch resolves.
    const defLoading = document.getElementById('saucepanCharDefinitionLoading');
    if (defLoading) defLoading.style.display = 'block';
    for (const id of [
        'saucepanCharDescriptionSection',
        'saucepanCharScenarioSection',
        'saucepanCharMesExampleSection',
        'saucepanCharFirstMsgSection',
        'saucepanCharAltGreetingsSection',
        'saucepanCharGallerySection',
    ]) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }
    const greetingsStat = document.getElementById('saucepanCharGreetingsStat');
    if (greetingsStat) greetingsStat.style.display = 'none';
    const galleryGrid = document.getElementById('saucepanCharGalleryGrid');
    if (galleryGrid) galleryGrid.innerHTML = '';

    // Import button - neutral loading state until the definition resolves.
    setImportButtonState(inLibrary ? 'inLibrary' : 'loading', hit);

    modal.classList.remove('hidden');
    const charBody = modal.querySelector('.browse-char-body');
    if (charBody) charBody.scrollTop = 0;

    const fetchToken = ++saucepanDetailFetchToken;
    saucepanDetailFetchPromise = fetchAndPopulateDetails(hit, fetchToken);
}

function paintBodySection(sectionId, elId, content, name) {
    const section = document.getElementById(sectionId);
    const el = document.getElementById(elId);
    if (!section) return;
    if (content && content.trim()) {
        section.style.display = 'block';
        if (el) {
            deferRender(el, () => safePurify(formatRichText(content, name, true), BROWSE_PURIFY_CONFIG));
            if (elId === 'saucepanCharFirstMsg' || elId === 'saucepanCharMesExample') {
                el.dataset.fullContent = content;
            }
        }
    } else {
        section.style.display = 'none';
        if (el) el.innerHTML = '';
    }
}

// Description renders in the sandboxed iframe so authored card CSS stays contained
function paintBodySectionSecure(sectionId, elId, content, name) {
    const section = document.getElementById(sectionId);
    const el = document.getElementById(elId);
    if (!section) return;
    if (content && content.trim()) {
        section.style.display = 'block';
        if (el) {
            if (!el.querySelector('iframe')) el.innerHTML = skeletonLines(3);
            deferCall(el, () => renderCardHtmlSecure(content, name, el));
        }
    } else {
        section.style.display = 'none';
        if (el) {
            cleanupCreatorNotesContainer(el);
            el.innerHTML = '';
        }
    }
}

function renderTokenCTA({ locked = false } = {}) {
    for (const id of [
        'saucepanCharScenarioSection',
        'saucepanCharFirstMsgSection',
        'saucepanCharMesExampleSection',
        'saucepanCharAltGreetingsSection',
    ]) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }
    const section = document.getElementById('saucepanCharDescriptionSection');
    const el = document.getElementById('saucepanCharDescription');
    if (section) section.style.display = 'block';
    if (el) {
        el.innerHTML = (locked ? renderLockedDefBanner() : '') + buildProviderNotice({
            kind: 'info',
            layout: 'cta',
            icon: 'fa-solid fa-key',
            message: "A Saucepan token is required to load this character's full definition.",
            hint: 'Log in or paste a Bearer token in the Saucepan account settings to enable native extraction.',
            actions: [{ key: 'auth', label: 'Configure Token', icon: 'fa-solid fa-right-to-bracket' }],
        });
        el.querySelector('[data-notice-action="auth"]')?.addEventListener('click', () => openSaucepanAuthUI());
    }
    setImportButtonState('auth');
}

function renderExtractionUnavailable({ locked = false, companion = null } = {}) {
    const canCapture = !!parseCaptureLink(CoreAPI.getSetting('saucepanCaptureLink'));
    const policy = capturePolicyHint(companion);
    for (const id of [
        'saucepanCharScenarioSection',
        'saucepanCharFirstMsgSection',
        'saucepanCharMesExampleSection',
        'saucepanCharAltGreetingsSection',
    ]) {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    }
    const section = document.getElementById('saucepanCharDescriptionSection');
    const el = document.getElementById('saucepanCharDescription');
    if (section) section.style.display = 'block';
    if (el) {
        el.innerHTML = locked
            ? buildProviderNotice({
                kind: 'locked',
                layout: 'cta',
                message: "This companion's definition is locked by its creator.",
                hint: canCapture
                    ? (policy === 'yes'
                        ? 'Its creator allows custom providers, so a capture through your endpoint can recover the definition and its lore.'
                        : policy === 'no'
                            ? 'It only runs on Saucepan\'s own models, so no provider ever sees its prompt. You can still import an incomplete card.'
                            : policy === 'owner-only'
                                ? 'Its creator allows vetted providers only, so a capture only works if it is your own companion. You can still import an incomplete card.'
                                : 'Saucepan did not say which providers its creator allows. A capture works if custom providers are allowed (or it is your own companion); if not, it finds nothing and removes what it made. You can still import an incomplete card.')
                    : 'Native extraction cannot retrieve the character body. You can still import an incomplete card: portrait, greetings, tags, and the public blurb, with no definition. With a capture endpoint set up in Settings, companions that allow custom providers can be captured.',
                actions: [
                    ...(canCapture && policy !== 'no' ? [{ key: 'capture', label: 'Capture & import', icon: 'fa-solid fa-satellite-dish' }] : []),
                    { key: 'partial', label: 'Import anyway', icon: 'fa-solid fa-download', variant: 'secondary' },
                ],
            })
            : buildProviderNotice({
                kind: 'warning',
                layout: 'cta',
                message: "Could not load this character's definition.",
            });
        // Both buttons import this card, so neither may start while the other runs.
        const NOTICE = {
            capture: { opts: { capture: true }, idle: '<i class="fa-solid fa-satellite-dish"></i> Capture & import', busy: 'Capturing...' },
            partial: { opts: { allowPartial: true }, idle: '<i class="fa-solid fa-download"></i> Import anyway', busy: 'Importing...' },
        };
        for (const [key, spec] of Object.entries(NOTICE)) {
            el.querySelector(`[data-notice-action="${key}"]`)?.addEventListener('click', async () => {
                if (!saucepanSelectedChar) return;
                const buttons = () => Object.keys(NOTICE).map(k => [k, el.querySelector(`[data-notice-action="${k}"]`)]).filter(([, b]) => b);
                const setLabel = (label) => {
                    const btn = el.querySelector(`[data-notice-action="${key}"]`);
                    if (btn) btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(label)}`;
                };
                for (const [, b] of buttons()) b.disabled = true;
                setLabel(spec.busy);
                try {
                    await importSaucepanCharacter(saucepanSelectedChar, { ...spec.opts, onLabel: setLabel });
                } finally {
                    for (const [k, b] of buttons()) { b.disabled = false; b.innerHTML = NOTICE[k].idle; }
                }
            });
        }
        // Reopened while an import of this card is still stopping: nothing to start yet.
        if (saucepanImportsInFlight.has(getCharId(saucepanSelectedChar))) {
            for (const k of ['capture', 'partial']) { const b = el.querySelector(`[data-notice-action="${k}"]`); if (b) b.disabled = true; }
        }
    }
    setImportButtonState('unavailable');
}

function renderSaucepanGallery(portraits) {
    const section = document.getElementById('saucepanCharGallerySection');
    const grid = document.getElementById('saucepanCharGalleryGrid');
    const label = document.getElementById('saucepanCharGalleryLabel');
    if (!section || !grid) return;
    if (!Array.isArray(portraits) || portraits.length === 0) {
        section.style.display = 'none';
        grid.innerHTML = '';
        if (label) label.textContent = '';
        return;
    }
    section.style.display = 'block';
    if (label) label.textContent = `(${portraits.length})`;
    grid.innerHTML = portraits.map(p => {
        // CORP headers block hotlinking; route through cl-helper's proxy.
        // Portrait images come back as { id } only, so build the CDN URL from it.
        const explicit = p?.image?.highres_url || p?.image?.url;
        const url = resolveSaucepanImageUrl(explicit || saucepanCdnUrl(p?.image?.id));
        if (!url) return '';
        // Thumb stays at the small variant; the full-screen viewer reads data-full.
        const full = resolveSaucepanImageUrl(explicit || saucepanCdnUrl(p?.image?.id, SAUCEPAN_IMG_FULL));
        const title = p?.description || p?.name || 'Gallery image';
        return `<div class="browse-gallery-cell"><img class="browse-gallery-thumb" src="${escapeHtml(url)}" data-full="${escapeHtml(full)}" alt="${escapeHtml(title)}" title="${escapeHtml(title)}" loading="lazy" onload="this.parentElement.classList.add('loaded')" onerror="this.parentElement.classList.add('load-failed')"></div>`;
    }).join('');
}

async function fetchAndPopulateDetails(hit, token) {
    const charId = getCharId(hit);
    const name = hit.name || 'Unknown';

    try {
        // Companion detail is Bearer-authed like every non-CDN saucepan route (cl-helper injects
        // the stored token): it surfaces open_definition (lock state), portraits, the blurb.
        let companion = hit._fullCompanion || null;
        if (!companion) {
            companion = await fetchSaucepanCompanion(charId).catch(() => null);
        }
        if (token !== saucepanDetailFetchToken) return;

        const lockedDef = !!companion && companion.open_definition === false;

        // Richer stats from detail
        if (companion) {
            const chatsEl = document.getElementById('saucepanCharChats');
            const favsEl = document.getElementById('saucepanCharFavorites');
            const tokensEl = document.getElementById('saucepanCharTokens');
            const chats = parseInt(companion.chat_count, 10);
            const favs = parseInt(companion.favorite_count, 10);
            const toks = parseInt(companion.card_token_count, 10);
            if (chatsEl && chats) chatsEl.textContent = formatNumber(chats);
            if (favsEl && favs) favsEl.textContent = formatNumber(favs);
            if (tokensEl && toks) tokensEl.textContent = formatNumber(toks);
        }

        // Creator notes: the profile long-description (the creator's commentary) when served;
        // the short blurb is only the fallback, it is tagline material.
        const blurb = (companion?.short_description || hit.description || '').trim();
        updateSaucepanTagline(blurb, name);
        const profileNotes = (assembleSaucepanProfileDescription(companion) || blurb).trim();
        const creatorNotesSection = document.getElementById('saucepanCharCreatorNotesSection');
        const creatorNotesEl = document.getElementById('saucepanCharCreatorNotes');
        if (profileNotes) {
            if (creatorNotesSection) creatorNotesSection.style.display = 'block';
            if (creatorNotesEl) {
                if (!creatorNotesEl.querySelector('iframe')) creatorNotesEl.innerHTML = skeletonLines(2);
                deferCall(creatorNotesEl, () => renderCreatorNotesSecure(profileNotes, name, creatorNotesEl));
            }
        } else {
            if (creatorNotesSection) creatorNotesSection.style.display = 'none';
            if (creatorNotesEl) cleanupCreatorNotesContainer(creatorNotesEl);
        }

        // Portrait gallery
        renderSaucepanGallery(companion?.portraits);

        // Native extraction requires a token.
        const defLoading = document.getElementById('saucepanCharDefinitionLoading');
        if (!hasSaucepanToken()) {
            if (defLoading) defLoading.style.display = 'none';
            renderTokenCTA({ locked: lockedDef });
            return;
        }

        const v2Card = await fetchSaucepanV2Card(hit).catch(() => null);
        if (token !== saucepanDetailFetchToken) return;
        if (defLoading) defLoading.style.display = 'none';

        if (!v2Card?.data) {
            renderExtractionUnavailable({ locked: lockedDef, companion });
            return;
        }

        // Cache the V2 card on the selected hit for the pre-import duplicate check.
        if (saucepanSelectedChar && getCharId(saucepanSelectedChar) === charId) {
            saucepanSelectedChar._v2Card = v2Card;
        }

        const data = v2Card.data;
        // Companion Core -> Description (the character body)
        paintBodySectionSecure('saucepanCharDescriptionSection', 'saucepanCharDescription', data.description, name);
        // Scenario is empty for Saucepan cards, but paint defensively.
        paintBodySection('saucepanCharScenarioSection', 'saucepanCharScenario', data.scenario, name);
        paintBodySection('saucepanCharFirstMsgSection', 'saucepanCharFirstMsg', data.first_mes, name);
        paintBodySection('saucepanCharMesExampleSection', 'saucepanCharMesExample', data.mes_example, name);
        renderAltGreetings(data.alternate_greetings, name);

        // Enable import now that a usable definition is confirmed.
        setImportButtonState(isCharInLocalLibrary(hit) ? 'inLibrary' : 'import', hit);
    } catch (err) {
        debugLog('[SaucepanBrowse] Detail fetch error:', err);
        if (token === saucepanDetailFetchToken) {
            const defLoading = document.getElementById('saucepanCharDefinitionLoading');
            if (defLoading) defLoading.style.display = 'none';
            renderExtractionUnavailable({});
        }
    }
}

function renderAltGreetings(greetings, charName) {
    const section = document.getElementById('saucepanCharAltGreetingsSection');
    const listEl = document.getElementById('saucepanCharAltGreetings');
    const countEl = document.getElementById('saucepanCharAltGreetingsCount');
    if (!section || !listEl) return;

    const greetingsStat = document.getElementById('saucepanCharGreetingsStat');
    const greetingsCountEl = document.getElementById('saucepanCharGreetingsCount');

    if (!Array.isArray(greetings) || greetings.length === 0) {
        section.style.display = 'none';
        listEl.innerHTML = '';
        if (countEl) countEl.textContent = '';
        if (greetingsStat) greetingsStat.style.display = 'none';
        CoreAPI.setBrowseAltGreetings([]);
        return;
    }

    if (greetingsStat) greetingsStat.style.display = 'flex';
    // +1 accounts for the first_mes greeting.
    if (greetingsCountEl) greetingsCountEl.textContent = String(greetings.length + 1);

    const buildPreview = (text) => {
        const cleaned = (text || '').replace(/\s+/g, ' ').trim();
        if (!cleaned) return 'No content';
        return cleaned.length > 90 ? `${cleaned.slice(0, 87)}...` : cleaned;
    };

    section.style.display = 'block';
    listEl.innerHTML = greetings.map((greeting, idx) => {
        const label = `#${idx + 1}`;
        const preview = escapeHtml(buildPreview(greeting));
        return `
            <details class="browse-alt-greeting" data-greeting-idx="${idx}">
                <summary>
                    <span class="browse-alt-greeting-index">${label}</span>
                    <span class="browse-alt-greeting-preview">${preview}</span>
                    <span class="browse-alt-greeting-chevron"><i class="fa-solid fa-chevron-down"></i></span>
                </summary>
                <div class="browse-alt-greeting-body"></div>
            </details>
        `;
    }).join('');

    listEl.querySelectorAll('details.browse-alt-greeting').forEach(details => {
        details.addEventListener('toggle', function onToggle() {
            if (!details.open) return;
            const body = details.querySelector('.browse-alt-greeting-body');
            if (body && !body.dataset.rendered) {
                const idx = parseInt(details.dataset.greetingIdx, 10);
                if (greetings[idx] != null) {
                    deferRender(body, () => safePurify(formatRichText(greetings[idx], charName, true), BROWSE_PURIFY_CONFIG));
                }
                body.dataset.rendered = '1';
            }
        }, { once: true });
    });

    if (countEl) countEl.textContent = `(${greetings.length})`;
    CoreAPI.setBrowseAltGreetings(greetings);
}

function cleanupCharModal() {
    BrowseView.closeAvatarViewer();
    CoreAPI.setBrowseAltGreetings(null);
    const sectionIds = [
        'saucepanCharDescription',
        'saucepanCharScenario',
        'saucepanCharFirstMsg',
        'saucepanCharMesExample',
        'saucepanCharAltGreetings',
        'saucepanCharTags',
        'saucepanCharGalleryGrid',
    ];
    for (const id of sectionIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.innerHTML = '';
        delete el.dataset.fullContent;
    }
    const notesEl = document.getElementById('saucepanCharCreatorNotes');
    if (notesEl) cleanupCreatorNotesContainer(notesEl);
}

function closePreviewModal() {
    saucepanDetailFetchToken++;
    saucepanDetailFetchPromise = null;
    // Closing the card stops its import: a capture drives the user's Saucepan account, and
    // cl-helper deletes the throwaway chat and provider as it unwinds.
    if (saucepanImportRun) { saucepanImportRun.abort(); saucepanImportRun = null; }
    cleanupCharModal();
    const modal = document.getElementById('saucepanCharModal');
    if (modal) modal.classList.add('hidden');
    saucepanSelectedChar = null;
}

// ========================================
// IMPORT
// ========================================

// The import the open card owns (closing the card aborts it), and every import still running by
// character id: one that was cancelled takes a moment to stop, and must not get a twin meanwhile.
let saucepanImportRun = null;
// charId -> the import's controller, so an old import ending never releases a newer one's guard.
const saucepanImportsInFlight = new Map();

/** Closing the card stopped an import that had begun its work. */
function sayImportStopped(name) {
    showToast(`"${name || 'The companion'}" was not imported: closing its card stopped the import. Open it again and press Import to finish.`, 'info', 8000);
}

async function importSaucepanCharacter(hit, opts = {}) {
    const charId = String(getCharId(hit) || '');
    if (!charId || saucepanImportsInFlight.has(charId)) return;
    // A locked card's main button must fall back to unavailable, never to an armed Import.
    const failState = (opts.allowPartial || opts.capture) ? 'unavailable' : 'import';
    const session = saucepanDetailFetchToken;
    const run = new AbortController();
    saucepanImportRun?.abort();
    saucepanImportRun = run;
    saucepanImportsInFlight.set(charId, run);
    const release = () => { if (saucepanImportsInFlight.get(charId) === run) saucepanImportsInFlight.delete(charId); };
    // Until the provider starts its network work there is nothing to wait for: a card closed before
    // then (Back on the duplicate warning, say) is free to import again at once.
    let started = false;
    run.signal.addEventListener('abort', () => { if (!started) release(); }, { once: true });
    const live = () => saucepanImportRun === run && !run.signal.aborted;

    const importBtn = document.getElementById('saucepanImportBtn');
    const setBtn = (html) => { if (importBtn && live()) { importBtn.disabled = true; importBtn.innerHTML = html; } };
    setBtn('<i class="fa-solid fa-spinner fa-spin"></i> Checking...');

    let inheritedGalleryId = null;
    // Replace: the character to delete, but only once the new card is ready to be written.
    let toReplace = null;
    let replaced = false;
    let replaceGuard = null;   // puts the old card back if the new one is never written
    let charName = hit.name || '';

    try {
        if (saucepanDetailFetchPromise) {
            try { await saucepanDetailFetchPromise; } catch { /* ignore */ }
        }
        if (!live()) return;

        // Prefer the natively-extracted V2 for a richer duplicate check.
        const v2 = hit._v2Card?.data || null;
        charName = v2?.name || hit.name || '';
        const charCreator = v2?.creator || getCreatorName(hit) || '';

        const duplicateMatches = await checkCharacterForDuplicatesAsync({
            name: charName,
            creator: charCreator,
            fullPath: charId,
            description: v2?.description || '',
            first_mes: v2?.first_mes || '',
            scenario: v2?.scenario || '',
        });
        if (!live()) return;

        if (duplicateMatches && duplicateMatches.length > 0) {
            setBtn('<i class="fa-solid fa-exclamation-triangle"></i> Duplicate found...');

            const avatarUrl = resolveSaucepanImageUrl(hit.avatar || '') || '/img/ai4.png';
            const result = await showPreImportDuplicateWarning({
                name: charName,
                creator: charCreator,
                fullPath: charId,
                avatarUrl,
            }, duplicateMatches);
            if (!live()) return;

            if (result.choice === 'skip') {
                showToast('Import cancelled', 'info');
                saucepanImportRun = null;
                setImportButtonState(failState, hit);
                return;
            }

            if (result.choice === 'replace') {
                toReplace = duplicateMatches[0].char;
                inheritedGalleryId = getCharacterGalleryId(toReplace);
            }
        }

        setBtn('<i class="fa-solid fa-spinner fa-spin"></i> Importing...');

        const provider = CoreAPI.getProvider('saucepan');
        if (!provider?.importCharacter) throw new Error('Saucepan provider not available');

        // The provider re-runs native extraction and downloads the avatar; a capture (the
        // notice's, or the default one on import) reports its steps here.
        started = true;
        const result = await provider.importCharacter(charId, hit, {
            inheritedGalleryId,
            // The old character goes only now, when the new one is complete; the provider then
            // writes it even if the card is closed, so a Replace never ends with neither.
            beforeWrite: toReplace ? async () => {
                setBtn('<i class="fa-solid fa-spinner fa-spin"></i> Replacing...');
                replaceGuard = await CoreAPI.deleteCharacterForReplace(toReplace);
                replaced = replaceGuard.deleted;
                if (!replaced) console.warn('[SaucepanBrowse] Could not delete existing character, proceeding anyway');
            } : undefined,
            allowPartial: !!opts.allowPartial,
            capture: !!opts.capture,
            signal: run.signal,
            onProgress: (label) => {
                if (!live()) return;
                setBtn(`<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(label)}`);
                opts.onLabel?.(label);
            },
        });
        const stillOpen = live();
        if (!result.success) {
            // The old character is gone and the new one was not written: say so, card open or not.
            if (replaced) {
                if (stillOpen) { saucepanImportRun = null; setImportButtonState(failState, hit); }
                const back = await replaceGuard?.restore();
                showToast(back
                    ? `Import failed (${result.error || 'import failed'}): "${charName}" was put back as it was.`
                    : `Import failed: "${charName}" was removed from your library and not replaced (${result.error || 'import failed'}).`, 'error', 12000);
                return;
            }
            // The reader closed the card: a cancel, not a failure, but it is said (a phone's Back
            // looks like it would leave the import running).
            if (result.cancelled || !stillOpen) { sayImportStopped(charName); return; }
            throw new Error(result.error || 'Import failed');
        }
        if (stillOpen) saucepanImportRun = null;

        const mediaUrls = result.embeddedMediaUrls || [];
        const galleryPageUrls = result.galleryPageUrls || [];
        const hasGallery = !!result.hasGallery;
        const showSummary = stillOpen && (hasGallery || mediaUrls.length > 0 || galleryPageUrls.length > 0)
            && getSetting('importMediaAction') !== 'none';

        const summaryArgs = {
            galleryCharacters: hasGallery ? [{
                name: result.characterName,
                provider,
                linkInfo: { providerId: 'saucepan', id: result.providerCharId },
                url: saucepanCompanionUrl(result.providerCharId),
                avatar: result.fileName,
                galleryId: result.galleryId,
                cardData: result.cardData,
            }] : [],
            mediaCharacters: (mediaUrls.length > 0 || galleryPageUrls.length > 0) ? [{
                characterName: result.characterName,
                name: result.characterName,
                fileName: result.fileName,
                avatar: result.fileName,
                galleryId: result.galleryId,
                mediaUrls,
                galleryPageUrls,
                cardData: result.cardData,
            }] : [],
        };

        // A close that came too late to stop it still leaves a card in the library: finish the
        // bookkeeping, but never close a preview opened since.
        await finishBrowseImport({
            view,
            summaryArgs,
            showSummary,
            closePreview: () => { if (stillOpen && saucepanDetailFetchToken === session) closePreviewModal(); },
            importBtn: stillOpen ? importBtn : null,
            characterName: result.characterName,
            avatarFileName: result.fileName,
            markImported: () => markCardAsImported(charId),
        });
    } catch (err) {
        if (!live()) {
            if (started && run.signal.aborted) sayImportStopped(charName);
            return;
        }
        saucepanImportRun = null;
        console.error('[SaucepanBrowse] Import failed:', err);
        showToast(`Import failed: ${err.message}`, 'error');
        setImportButtonState(failState, hit);
    } finally {
        release();
        // Reopened while this import was stopping: the card can import again now.
        if (saucepanDetailFetchToken !== session && saucepanSelectedChar && String(getCharId(saucepanSelectedChar)) === charId) {
            const b = document.getElementById('saucepanImportBtn');
            if (b?.dataset.waiting) {
                delete b.dataset.waiting;
                setImportButtonState(b.dataset.waitingFor || 'import', saucepanSelectedChar);
            }
            for (const k of ['capture', 'partial']) {
                const nb = document.getElementById('saucepanCharDescription')?.querySelector(`[data-notice-action="${k}"]`);
                if (nb) nb.disabled = false;
            }
        }
    }
}

function markCardAsImported(charId) {
    const grid = document.getElementById('saucepanGrid');
    if (!grid) return;
    const card = grid.querySelector(`[data-saucepan-id="${CSS.escape(String(charId))}"]`);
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
// AUTH UI
// ========================================

/**
 * Focus the Saucepan account section of the settings modal. The full auth UI
 * (handle/password login, token paste, validate/clear) already lives in the
 * settings modal (library.html / library.js), so this reuses it rather than
 * duplicating a login modal.
 */
function openSaucepanAuthUI() {
    const opened = CoreAPI.openSettingsToSection('online', () => {
        const section = document.getElementById('settingsSaucepanSection');
        if (section) section.open = true;
        const tokenInput = document.getElementById('settingsSaucepanToken');
        const group = tokenInput?.closest('.settings-group') || tokenInput;
        group?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        document.getElementById('settingsSaucepanHandle')?.focus?.();
    });
    if (!opened) showToast('Open Settings to configure your Saucepan account.', 'info');
}

// ========================================
// EVENT WIRING
// ========================================

let delegatesInitialized = false;
let modalEventsAttached = false;

function initSaucepanView() {
    if (delegatesInitialized) return;
    delegatesInitialized = true;

    const creatorSortEl = document.getElementById('saucepanCreatorSortSelect');
    if (creatorSortEl) {
        creatorSortEl.value = saucepanCreatorSortMode;
        CoreAPI.initCustomSelect?.(creatorSortEl);
    }

    // Grid card click -> open preview / browse creator (delegation)
    const grid = document.getElementById('saucepanGrid');
    if (grid) {
        grid.addEventListener('click', (e) => {
            const authorLink = e.target.closest('.browse-card-creator-link');
            if (authorLink) {
                e.stopPropagation();
                const handle = authorLink.dataset.author;
                if (handle) browseCreator(handle);
                return;
            }
            const card = e.target.closest('.browse-card');
            if (!card) return;
            const charId = card.dataset.saucepanId;
            if (!charId) return;
            const hit = saucepanCharacters.find(c => String(getCharId(c)) === charId);
            if (hit) openPreviewModal(hit);
        });
    }

    // Search
    on('saucepanSearchInput', 'keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doSearch(); }
    });
    on('saucepanSearchInput', 'input', (e) => {
        const clearBtn = document.getElementById('saucepanClearSearchBtn');
        if (clearBtn) clearBtn.classList.toggle('hidden', !(e.target.value || '').trim());
    });
    on('saucepanSearchBtn', 'click', () => doSearch());
    on('saucepanClearSearchBtn', 'click', () => {
        const input = document.getElementById('saucepanSearchInput');
        const clearBtn = document.getElementById('saucepanClearSearchBtn');
        if (input) input.value = '';
        if (clearBtn) clearBtn.classList.add('hidden');
        if (saucepanBrowseMode === 'creator') {
            clearCreatorFilter();
        } else if (saucepanState.query) {
            searchFor('');
        }
    });

    // Creator search
    on('saucepanCreatorSearchInput', 'keypress', (e) => {
        if (e.key === 'Enter') performCreatorSearch();
    });
    on('saucepanCreatorSearchBtn', 'click', () => performCreatorSearch());
    on('saucepanClearCreatorBtn', 'click', () => clearCreatorFilter());

    // Load more
    on('saucepanLoadMoreBtn', 'click', () => {
        if (saucepanIsLoading) return;
        // Each user action gets a fresh auto-top-up budget, or the chain is dead after page one
        saucepanAutoTopUps = 0;
        saucepanTopUpVisible = 0;
        if (saucepanBrowseMode === 'creator') saucepanCurrentOffset += PAGE_SIZE;
        else saucepanCurrentPage++;
        loadCharacters(true);
    });

    // Creator banner sort
    on('saucepanCreatorSortSelect', 'change', () => {
        const el = document.getElementById('saucepanCreatorSortSelect');
        if (!el) return;
        saucepanCreatorSortMode = el.value;
        saucepanCurrentOffset = 0;
        loadCharacters(false);
    });

    // Refresh (the sheet's result line presses this one too)
    on('saucepanRefreshBtn', 'click', () => {
        if (saucepanBrowseMode === 'creator') {
            _saucepanCreatorFullList = [];
            saucepanCurrentOffset = 0;
        } else {
            saucepanCurrentPage = 1;
        }
        loadCharacters(false);
    });

    // Search, sort and every filter are on the filter sheet
    on('saucepanFiltersBtn', 'click', (e) => {
        e.stopPropagation();
        CoreAPI.closeAllTopbarDropdowns?.();
        view.openFilterSheet();
    });

    // Eager-load the fandom vocabulary so the sheet's Fandoms open populated.
    ensureSaucepanFandomsLoaded().then(() => { if (_saucepanFandomList) view.refreshFilterSheet(); });

    ensureModalEventsAttached();
    debugLog('Saucepan view initialized');
}

function ensureModalEventsAttached() {
    if (modalEventsAttached) return;
    if (!document.getElementById('saucepanCharModal')) return;
    modalEventsAttached = true;

    const overlay = document.getElementById('saucepanCharModal');
    BrowseView.wireTitleScroll(document.getElementById('saucepanCharName'), overlay, overlay?.querySelector('.browse-char-modal'));

    on('saucepanCharClose', 'click', () => closePreviewModal());

    const galleryGrid = document.getElementById('saucepanCharGalleryGrid');
    if (galleryGrid) {
        galleryGrid.addEventListener('click', (e) => {
            if (e.target.classList.contains('browse-gallery-thumb')) {
                const thumbs = [...galleryGrid.querySelectorAll('.browse-gallery-thumb')];
                const urls = thumbs.map(t => t.dataset.full || t.src);
                const idx = thumbs.indexOf(e.target);
                BrowseView.openAvatarViewer(urls[idx], e.target.src, urls, idx);
            }
        });
    }

    const creatorLink = document.getElementById('saucepanCharCreator');
    if (creatorLink) {
        creatorLink.addEventListener('click', (e) => {
            e.preventDefault();
            const handle = getCreatorName(saucepanSelectedChar);
            if (handle) {
                closePreviewModal();
                browseCreator(handle);
            }
        });
    }

    // Desktop only; on mobile bail before stopPropagation so the delegated tap runs.
    const avatar = document.getElementById('saucepanCharAvatar');
    if (avatar) {
        avatar.addEventListener('click', (e) => {
            if (isMobileMode()) return;
            e.stopPropagation();
            if (!avatar.src || avatar.src.endsWith('/img/ai4.png')) return;
            BrowseView.openAvatarViewer(avatar.dataset.full || avatar.src, avatar.src);
        });
    }

    on('saucepanImportBtn', 'click', () => {
        const importBtn = document.getElementById('saucepanImportBtn');
        if (importBtn?.dataset.authNeeded) {
            openSaucepanAuthUI();
            return;
        }
        if (saucepanSelectedChar) importSaucepanCharacter(saucepanSelectedChar);
    });

    if (overlay) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closePreviewModal();
        });
    }

    window.registerOverlay?.({ id: 'saucepanCharModal', tier: 7, close: () => closePreviewModal() });
    window.registerOverlay?.({ id: 'saucepanCreatorBanner', tier: 9, close: () => clearCreatorFilter() });
}

// ========================================
// BROWSE VIEW CLASS
// ========================================

class SaucepanBrowseView extends BrowseView {
    constructor(provider) {
        super(provider);
        view = this;
    }

    // -- Filter sheet and saved searches contract --

    get supportsFilterSheet() { return true; }
    getFilterState() { return getSaucepanFilterState(); }
    applyFilterState(state, opts) { return applySaucepanFilterState(state, opts); }
    getFeatureKeys() { return [...SAUCEPAN_FEATURE_KEYS]; }

    /** Lists one creator's companions (the same as tapping their name). */
    browseCreator(handle, opts = {}) {
        browseCreator(handle, opts);
    }

    // A creator's list comes whole, without tags, sort, fandoms or Locked too: while browsing one,
    // the strip shows only what that list applies (CL's own filters and Spicy), so a ✕ there stays on it.
    stripChips(state) {
        const chips = super.stripChips(state);
        return saucepanBrowseMode === 'creator' ? chips.filter(c => CREATOR_STRIP_CHIPS.includes(c.id)) : chips;
    }

    stripDefaultLine() {
        return saucepanBrowseMode === 'creator' ? `Companions by ${saucepanCreatorName || saucepanCreatorHandle}` : super.stripDefaultLine();
    }

    getSheetSpec() {
        return saucepanSheetSpec(this, {
            signedIn,
            discoveredTags: () => saucepanDiscoveredTags,
            fandoms: () => _saucepanFandomList,
            loadFandoms: askForFandomsOnce,
        });
    }

    openFilterSheet(opts) {
        // who is signed in decides whether Creators shows; the sheet refreshes when the answer lands
        ensureSaucepanMe();
        _saucepanFandomsAsked = false;
        super.openFilterSheet(opts);
    }

    /** The result line's " · from “name”" follows the saved row. */
    refreshSheetTop() {
        super.refreshSheetTop();
        refreshResultLine();
    }

    // -- Library lookup contract --

    _extractProviderIds(char, idSet) {
        const ext = char.data?.extensions || char.extensions;
        const sp = ext?.saucepan;
        if (sp?.id) idSet.add(String(sp.id));
        // Back-compat: cards imported while Saucepan lived inside DataCat carry
        // extensions.datacat with sourceKind === 'saucepan'.
        const dc = ext?.datacat;
        if (dc?.id && dc.sourceKind === 'saucepan') idSet.add(String(dc.id));
    }

    refreshInLibraryBadges() {
        super.refreshInLibraryBadges(card => {
            const id = card.dataset.saucepanId;
            const name = card.querySelector('.browse-card-name')?.textContent || '';
            const creatorEl = card.querySelector('.browse-card-creator-link');
            const creatorName = creatorEl?.dataset.author || creatorEl?.textContent || '';
            return isCharInLocalLibrary({ character_id: id, name, creator_name: creatorName });
        }, ['saucepanGrid']);
    }

    // -- Mobile / registry contract --

    get previewModalId() { return 'saucepanCharModal'; }

    get savedCardAttr() { return 'saucepanId'; }
    savedPreviewFor(card) {
        const key = card.dataset.saucepanId;
        return key ? saucepanCharacters.find(c => String(getCharId(c)) === key) || null : null;
    }
    savedKeyOf(hit) { return hit ? String(getCharId(hit) ?? '') : null; }
    savedInLibrary(hit) { return !!hit && isCharInLocalLibrary(hit); }

    closePreview() { closePreviewModal(); }

    _getImageGridIds() { return ['saucepanGrid']; }

    get mobileFilterIds() {
        // Sort and filters are on the filter sheet; Refresh is pressed by the sheet's result line.
        return { sort: null, tags: 'saucepanFiltersBtn', filters: null, nsfw: null, refresh: 'saucepanRefreshBtn' };
    }

    getSettingsConfig() {
        return {
            browseSortOptions: SAUCEPAN_SORT_OPTIONS.map(({ value, label }) => ({ value, label })),
            followingSortOptions: [],
            viewModes: [],
        };
    }

    getSearchModes() { return ['character', 'creator']; }
    getSearchInputId(mode) {
        return mode === 'creator' ? 'saucepanCreatorSearchInput' : 'saucepanSearchInput';
    }
    getSearchPlaceholder(mode) {
        return mode === 'creator' ? 'Saucepan creator handle...' : 'Search Saucepan or paste a URL...';
    }

    // -- Infinite scroll --

    canLoadMore() {
        return saucepanHasMore && !saucepanIsLoading;
    }

    loadMore() {
        if (saucepanIsLoading) return;
        saucepanAutoTopUps = 0;
        saucepanTopUpVisible = 0;
        if (saucepanBrowseMode === 'creator') saucepanCurrentOffset += PAGE_SIZE;
        else saucepanCurrentPage++;
        loadCharacters(true);
    }

    // -- Filter Bar --

    renderFilterBar() {
        // Search, sort and every filter are on the sheet; the toolbar keeps the ways in and Refresh.
        return `
            <div class="browse-more-filters">
                <button id="saucepanFiltersBtn" class="glass-btn" title="Search, sort and filters">
                    <i class="fa-solid fa-sliders"></i> <span id="saucepanFiltersBtnLabel">Filters</span>
                </button>
            </div>

            <!-- Refresh -->
            <button id="saucepanRefreshBtn" class="glass-btn icon-only" title="Refresh">
                <i class="fa-solid fa-sync"></i>
            </button>
        `;
    }

    // -- Main View --

    renderView() {
        return `
            <div id="saucepanBrowseSection" class="browse-section">
                ${this.renderSheetTopArea()}
                <div class="browse-search-bar">
                    <div class="browse-search-input-wrapper">
                        <i class="fa-solid fa-search"></i>
                        <input type="search" id="saucepanSearchInput" placeholder="Search Saucepan or paste a companion URL..." autocomplete="one-time-code">
                        <button id="saucepanClearSearchBtn" class="browse-search-clear hidden" title="Clear search">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                        <button id="saucepanSearchBtn" class="browse-search-submit">
                            <i class="fa-solid fa-arrow-right"></i>
                        </button>
                    </div>
                    <div class="browse-creator-search">
                        <div class="browse-creator-search-wrapper">
                            <i class="fa-solid fa-user"></i>
                            <input type="search" id="saucepanCreatorSearchInput" placeholder="Creator handle or URL..." autocomplete="one-time-code">
                            <button id="saucepanCreatorSearchBtn" class="browse-search-submit" title="Browse a creator">
                                <i class="fa-solid fa-arrow-right"></i>
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Creator Banner -->
                <div id="saucepanCreatorBanner" class="browse-author-banner hidden">
                    <div class="browse-author-banner-content">
                        <i class="fa-solid fa-bowl-food"></i>
                        <span>Browsing characters by <strong id="saucepanCreatorBannerName">Creator</strong></span>
                    </div>
                    <div class="browse-author-banner-actions">
                        <select id="saucepanCreatorSortSelect" class="glass-select" title="Sort creator's characters">
                            ${CREATOR_SORT_OPTIONS.map(o => `<option value="${o.value}">${o.label}</option>`).join('')}
                        </select>
                        <button id="saucepanClearCreatorBtn" class="glass-btn icon-only" title="Clear creator filter">
                            <i class="fa-solid fa-times"></i>
                        </button>
                    </div>
                </div>

                <div id="saucepanPolicyNote" class="browse-status-note hidden"><i class="fa-solid fa-spinner fa-spin"></i> Checking which companions allow custom providers…</div>
                <!-- Results Grid -->
                <div id="saucepanGrid" class="browse-grid"></div>

                <!-- Load More -->
                <div class="browse-load-more" id="saucepanLoadMore" style="display: none;">
                    <button id="saucepanLoadMoreBtn" class="glass-btn">
                        <i class="fa-solid fa-plus"></i> Load More
                    </button>
                </div>
            </div>
        `;
    }

    // -- Modals --

    renderModals() {
        return `
    <div id="saucepanCharModal" class="modal-overlay hidden">
        <div class="modal-glass browse-char-modal">
            <div class="modal-header">
                <div class="browse-char-header-info">
                    <img id="saucepanCharAvatar" src="/img/ai4.png" alt="" class="browse-char-avatar">
                    <div>
                        <h2 id="saucepanCharName">Character Name</h2>
                        <p class="browse-char-meta">
                            by <a id="saucepanCharCreator" href="#" class="creator-link browse-meta-identity" title="Click to browse this creator's characters">Creator</a>
                        </p>
                    </div>
                </div>
                <div class="modal-controls">
                    <a id="saucepanOpenInBrowserBtn" href="#" target="_blank" class="action-btn secondary" title="Open on Saucepan">
                        <i class="fa-solid fa-external-link"></i> Open
                    </a>
                    <button id="saucepanImportBtn" class="action-btn primary" title="Import to SillyTavern">
                        <i class="fa-solid fa-download"></i> Import
                    </button>
                    <button class="close-btn" id="saucepanCharClose">&times;</button>
                </div>
            </div>
            <div class="browse-char-body">
                <div class="browse-char-tagline" id="saucepanCharTaglineSection" style="display: none;">
                    <i class="fa-solid fa-quote-left"></i>
                    <div id="saucepanCharTagline" class="browse-tagline-text"></div>
                </div>
                <div class="browse-char-meta-grid">
                    <div class="browse-char-stats">
                        <div class="browse-stat">
                            <i class="fa-solid fa-comments"></i>
                            <span id="saucepanCharChats">0</span> chats
                        </div>
                        <div class="browse-stat">
                            <i class="fa-solid fa-heart"></i>
                            <span id="saucepanCharFavorites">0</span> favorites
                        </div>
                        <div class="browse-stat">
                            <i class="fa-solid fa-text-width"></i>
                            <span id="saucepanCharTokens">0</span> tokens
                        </div>
                        <div class="browse-stat" id="saucepanCharGreetingsStat" style="display: none;">
                            <i class="fa-solid fa-comment-dots"></i>
                            <span id="saucepanCharGreetingsCount">0</span> greetings
                        </div>
                        <div class="browse-stat">
                            <i class="fa-solid fa-calendar"></i>
                            <span id="saucepanCharDate">Unknown</span>
                        </div>
                    </div>
                    <div class="browse-char-tags" id="saucepanCharTags"></div>
                </div>

                <!-- Creator's Notes -->
                <div class="browse-char-section" id="saucepanCharCreatorNotesSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharCreatorNotes" data-label="Creator's Notes" data-icon="fa-solid fa-feather-pointed" title="Click to expand">
                        <i class="fa-solid fa-feather-pointed"></i> Creator's Notes
                    </h3>
                    <div id="saucepanCharCreatorNotes" class="scrolling-text"></div>
                </div>

                <!-- Definition loading indicator -->
                <div id="saucepanCharDefinitionLoading" class="browse-char-section" style="display: none;">
                    <div style="color: var(--text-secondary, #888); padding: 8px 0;"><i class="fa-solid fa-spinner fa-spin"></i> Loading character definition...</div>
                </div>

                <!-- Description (character body) -->
                <div class="browse-char-section" id="saucepanCharDescriptionSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharDescription" data-label="Description" data-icon="fa-solid fa-scroll" title="Click to expand">
                        <i class="fa-solid fa-scroll"></i> Description
                    </h3>
                    <div id="saucepanCharDescription" class="scrolling-text"></div>
                </div>

                <!-- Scenario -->
                <div class="browse-char-section" id="saucepanCharScenarioSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharScenario" data-label="Scenario" data-icon="fa-solid fa-theater-masks" title="Click to expand">
                        <i class="fa-solid fa-theater-masks"></i> Scenario
                    </h3>
                    <div id="saucepanCharScenario" class="scrolling-text"></div>
                </div>

                <!-- Example Messages -->
                <div class="browse-char-section browse-section-collapsed" id="saucepanCharMesExampleSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharMesExample" data-label="Example Messages" data-icon="fa-solid fa-comments" title="Click to expand">
                        <i class="fa-solid fa-comments"></i> Example Messages
                        <span class="browse-section-inline-toggle" title="Toggle inline"><i class="fa-solid fa-chevron-down"></i></span>
                    </h3>
                    <div id="saucepanCharMesExample" class="scrolling-text"></div>
                </div>

                <!-- First Message -->
                <div class="browse-char-section" id="saucepanCharFirstMsgSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharFirstMsg" data-label="First Message" data-icon="fa-solid fa-message" title="Click to expand">
                        <i class="fa-solid fa-message"></i> First Message
                    </h3>
                    <div id="saucepanCharFirstMsg" class="scrolling-text first-message-preview"></div>
                </div>

                <!-- Alternate Greetings -->
                <div class="browse-char-section" id="saucepanCharAltGreetingsSection" style="display: none;">
                    <h3 class="browse-section-title" data-section="browseAltGreetings" data-label="Alternate Greetings" data-icon="fa-solid fa-comments" title="Click to expand">
                        <i class="fa-solid fa-comments"></i> Alternate Greetings <span class="browse-section-count" id="saucepanCharAltGreetingsCount"></span>
                    </h3>
                    <div id="saucepanCharAltGreetings" class="browse-alt-greetings-list"></div>
                </div>

                <!-- Gallery (Saucepan portraits) -->
                <div class="browse-char-section" id="saucepanCharGallerySection" style="display: none;">
                    <h3 class="browse-section-title" data-section="saucepanCharGalleryGrid" data-label="Gallery" data-icon="fa-solid fa-images" title="Click to expand">
                        <i class="fa-solid fa-images"></i> Gallery <span class="browse-section-count" id="saucepanCharGalleryLabel"></span>
                    </h3>
                    <div id="saucepanCharGalleryGrid" class="browse-gallery-grid"></div>
                </div>
            </div>
        </div>
    </div>`;
    }

    // -- Lifecycle --

    init() {
        migrateLegacyDefaultSort(this.provider?.id || 'saucepan');
        super.init();
        this.buildLocalLibraryLookup();
        initSaucepanView();
        const grid = document.getElementById('saucepanGrid');
        if (grid) {
            this.observeImages(grid);
            renderSkeletonGrid(grid);
        }
    }

    applyDefaults(defaults) {
        const patch = {};
        const sort = SAUCEPAN_LEGACY_SORTS[defaults?.sort] ?? defaults?.sort;
        if (SAUCEPAN_SORTS.includes(sort)) patch.sort = sort;
        if (defaults?.hideOwned) patch.hideOwned = true;
        if (defaults?.hidePossible) patch.hidePossible = true;
        saucepanState = normalizeSaucepanState({ ...saucepanState, ...patch }).state;
        syncToolbar();
    }

    activate(container, options = {}) {
        if (options.domRecreated) {
            saucepanBrowseMode = 'recent';
            saucepanSelectedChar = null;
            saucepanCharacters = [];
            saucepanCurrentPage = 1;
            saucepanCurrentOffset = 0;
            saucepanTotalPages = 0;
            saucepanHasMore = true;
            saucepanIsLoading = false;
            saucepanGridRenderedCount = 0;
            saucepanCreatorHandle = '';
            saucepanCreatorName = '';
            _saucepanCreatorFullList = [];
            saucepanCreatorSortMode = 'chat_count';
            saucepanLastTotal = null;
            // a fresh search; Spicy and Content warnings as their settings left them
            saucepanState = normalizeSaucepanState(contentSettings()).state;
            alignSpicyFeature(this.provider?.id || 'saucepan');
        }
        super.activate(container, options);

        // After super.activate, so applyDefaults' sort is in effect before the request is built.
        delegatesInitialized = true;
        this.buildLocalLibraryLookup();
        // The top area is wired once per DOM; this re-wires one rebuilt without domRecreated.
        this._initSheetTop();
        syncToolbar();
        refreshResultLine();
        ensureSaucepanMe();
        const grid = document.getElementById('saucepanGrid');
        if (saucepanCharacters.length === 0) {
            loadCharacters(false);
        } else if (grid && grid.children.length === 0) {
            saucepanGridRenderedCount = 0;
            renderGrid(saucepanCharacters, false);
        } else {
            this.reconnectImageObserver();
        }
    }

    deactivate() {
        saucepanDetailFetchToken++;
        cancelPolicyChecks();
        delegatesInitialized = false;
        super.deactivate();
        this.disconnectImageObserver();
    }

    // -- Provider-facing hooks --

    /**
     * Open the preview modal for an in-app preview object built by the provider
     * (buildPreviewObject -> { id, name, description, avatar, tags, is_nsfw, creator_name }).
     */
    openPreview(previewChar) {
        if (!previewChar) return;
        // Live companion detail available -> full hit with real stats/portraits/tags.
        if (previewChar._companion) {
            openPreviewModal(hitFromCompanion(previewChar._companion, previewChar.id));
            return;
        }
        // Local fallback: build a minimal hit from the imported card.
        const hit = {
            character_id: previewChar.id,
            id: previewChar.id,
            name: previewChar.name || 'Unknown',
            avatar: previewChar.avatar || '',
            description: previewChar.description || '',
            tags: Array.isArray(previewChar.tags) ? previewChar.tags : [],
            creator_name: previewChar.creator_name || '',
            creator_id: previewChar.creator_id || '',
            isNsfw: !!previewChar.is_nsfw,
            primary_content_source_kind: 'saucepan',
            _source: 'saucepan',
        };
        openPreviewModal(hit);
    }

    /** Open the Saucepan account section of the settings modal. */
    openAuthUI() {
        openSaucepanAuthUI();
    }
}

const saucepanBrowseView = new SaucepanBrowseView();
export default saucepanBrowseView;
