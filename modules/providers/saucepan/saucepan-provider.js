// Saucepan Provider - implementation for saucepan.ai character source
//
// Saucepan exposes companion definitions through an authenticated REST API
// (proxied via cl-helper). Unlike JanitorAI, extraction is a direct, exact pull
// of the definition; the body ships as shuffled + decoy-padded fragments that
// saucepan-api reassembles client-side (cl-helper only transports raw JSON).
// A Bearer token (login or paste) is
// required for search and the definition/greeting fetch (anonymous search 403s).

import { ProviderBase } from '../provider-interface.js';
import CoreAPI from '../../core-api.js';
import { assignGalleryId, importFromPng, slugify } from '../provider-utils.js';
import saucepanBrowseView from './saucepan-browse.js';
import {
    setApiRequest as setSaucepanApiRequest,
    setSaucepanTokenGetter,
    hasSaucepanToken,
    searchSaucepan,
    resolveSaucepanImageUrl,
    fetchSaucepanCompanion,
    submitSaucepanExtraction,
    buildV2FromSaucepan,
    parseCaptureLink,
    captureSaucepanCompanion,
    applySaucepanCapture,
    hitFromCompanion,
    saucepanCompanionUrl,
    checkClHelperAvailable,
    saucepanLogin,
    pushSaucepanToken,
    validateSaucepanSession,
    clearSaucepanToken,
    setSaucepanRelogin,
    saucepanCdnUrl,
    SAUCEPAN_IMG_FULL,
} from './saucepan-api.js';

let api = null;

// What a capture can write into a card (applySaucepanCapture).
const CAPTURE_FILLABLE = ['description', 'system_prompt', 'post_history_instructions', 'mes_example', 'scenario'];
// A card captured before the capture recorded what it filled.
const FILLED_UNKNOWN = 'unrecorded';

/** The fields a capture wrote into this card, FILLED_UNKNOWN for an old capture, or null when never captured. */
function capturedFields(extensions) {
    const cap = extensions?.saucepan?.capture;
    if (!cap) return null;
    return Array.isArray(cap.filled) ? cap.filled.filter(f => typeof f === 'string') : FILLED_UNKNOWN;
}

/**
 * The fields an update check must not compare: what the capture filled. For an old capture that did
 * not record it, the fields Saucepan's own extraction cannot read now (the capture must have filled
 * those); a field it does read is compared, so the creator's real edits are offered.
 */
function protectedFields(captured, remoteData) {
    if (captured !== FILLED_UNKNOWN) return captured || [];
    return CAPTURE_FILLABLE.filter(f => !String(remoteData?.[f] ?? '').trim());
}

/** The import's message about a capture, from what it actually filled. */
function captureReport(card, capture, extractResult) {
    const filled = card.data.extensions?.saucepan?.capture?.filled || [];
    const chunks = capture.lore?.length || 0;
    const sends = capture.sends || 0;
    const over = `${chunks} lore chunk${chunks === 1 ? '' : 's'} over ${sends} message${sends === 1 ? '' : 's'}`;
    const locked = !!(extractResult.partial || extractResult.defLocked);
    if (locked && !String(card.data.description || '').trim()) {
        return {
            type: 'warning',
            message: `Saucepan capture: no definition came back (Saucepan's prompt had no "[ Roleplay Card ]" section), so the card has no description. Got ${over}; the captured prompt is kept with the card.`,
        };
    }
    const definition = locked && filled.includes('description') ? 'the locked definition and ' : '';
    return { type: 'success', message: `Captured ${definition}${over}` };
}

/** Pull gallery portraits off a companion detail object. */
function extractSaucepanPortraits(companion) {
    const portraits = companion?.portraits;
    if (!Array.isArray(portraits) || portraits.length === 0) return [];
    const out = [];
    for (const p of portraits) {
        // These feed the gallery DOWNLOAD (downloadMediaToMemory), which needs an
        // absolute external URL it can proxy on CORS failure, the relative cl-helper
        // proxy path fails isUrlSafeForDownload (invalid URL) and the private-IP guard.
        // Portraits come back as { id } only; saved-to-disk media takes the full variant.
        const url = p?.image?.highres_url || p?.image?.url
            || saucepanCdnUrl(p?.image?.id, SAUCEPAN_IMG_FULL) || null;
        if (!url) continue;
        // The image id IS the filename identity; the URL's last segment is the variant word.
        out.push({ url, id: p.image?.id || null, name: p.image?.id || null });
    }
    return out;
}

// ========================================
// PROVIDER CLASS
// ========================================

class SaucepanProvider extends ProviderBase {
    // ── Identity ────────────────────────────────────────────

    get id() { return 'saucepan'; }
    get name() { return 'Saucepan'; }
    get icon() { return 'fa-solid fa-utensils'; }
    get iconUrl() { return 'https://saucepan.ai/favicon.ico'; }
    get beta() { return true; }
    get disabledByDefault() { return true; }
    get enableWarning() { return 'Saucepan is an experimental source. Native definition extraction requires a Saucepan account (Bearer token) configured in this provider\'s settings.'; }
    get minClHelperVersion() { return '1.9.0'; }
    get browseView() { return saucepanBrowseView; }

    get linkStatFields() {
        return {
            stat1: { icon: 'fa-solid fa-comments', label: 'Chats' },
            stat2: { icon: 'fa-solid fa-heart', label: 'Favorites' },
            stat3: { icon: 'fa-solid fa-coins', label: 'Tokens' },
        };
    }

    // ── Lifecycle ───────────────────────────────────────────

    async init(coreAPI) {
        super.init(coreAPI);
        api = coreAPI;
        setSaucepanApiRequest(coreAPI.apiRequest);
        setSaucepanTokenGetter(() => coreAPI.getSetting('saucepanToken') || null);
        // "Stay signed in": when Saucepan stops taking the token, sign in again with the kept details
        setSaucepanRelogin(async () => {
            const handle = coreAPI.getSetting('saucepanHandle');
            const password = coreAPI.getSetting('saucepanPassword');
            if (!handle || !password || coreAPI.getSetting('saucepanRememberCredentials') === false) return false;
            const data = await saucepanLogin(handle, password);
            if (!data?.ok || !data.token) {
                console.warn('[SaucepanProvider] Signing in again failed:', data?.error || 'no token');
                return false;
            }
            coreAPI.setSetting('saucepanToken', data.token); // cl-helper's login keeps it too
            return true;
        });

        // Push any persisted Saucepan token into cl-helper so search and other
        // stateless proxy calls are authenticated without a manual login after
        // every server restart (cl-helper only holds the token in memory).
        // Deliberately not awaited: provider init runs sequentially inside the boot-critical
        // Tier 1 block, so blocking on a network round trip here delays every provider after
        // this one (and every page load for anyone holding a stale token, enabled or not).
        const saucepanToken = coreAPI.getSetting('saucepanToken');
        if (saucepanToken) {
            pushSaucepanToken(saucepanToken)
                .then(result => { if (!result.ok) console.warn('[SaucepanProvider] Failed to push Saucepan token:', result.error); })
                .catch(e => console.warn('[SaucepanProvider] Failed to push Saucepan token:', e.message));
        }
    }

    // ── View ────────────────────────────────────────────────

    get hasView() { return true; }

    renderFilterBar() { return saucepanBrowseView.renderFilterBar(); }
    renderView() { return saucepanBrowseView.renderView(); }
    renderModals() { return saucepanBrowseView.renderModals(); }

    async activate(container, options = {}) {
        saucepanBrowseView.activate(container, options);
    }

    deactivate() {
        saucepanBrowseView.deactivate();
    }

    // ── Character Linking ───────────────────────────────────

    getLinkInfo(char) {
        if (!char) return null;
        const extensions = char.data?.extensions || char.extensions;
        // Native namespace.
        const sp = extensions?.saucepan;
        if (sp?.id) {
            const captured = capturedFields(extensions);
            return {
                providerId: 'saucepan',
                id: sp.id,
                fullPath: String(sp.id),
                linkedAt: sp.linkedAt || null,
                // Native extraction never returns what a capture wrote, so an update check must
                // treat those fields as unknown rather than offer to blank them.
                ...(captured ? { capturedFields: captured } : {}),
            };
        }
        // Deliberately NO claim on extensions.datacat, even for saucepan-sourced rows:
        // a card imported through DataCat is a DataCat card. Silently transferring
        // ownership on inferred metadata would strand it (the shared unlink deletes
        // extensions.<provider.id>, so it could never be unlinked again) and takes a
        // data-ownership decision away from the user, who can re-link to Saucepan
        // explicitly if they want it.
        return null;
    }

    setLinkInfo(char, linkInfo) {
        if (!char) return;
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};

        if (linkInfo) {
            const existing = char.data.extensions.saucepan || {};
            char.data.extensions.saucepan = {
                id: linkInfo.id,
                linkedAt: linkInfo.linkedAt || existing.linkedAt || new Date().toISOString(),
                pageName: linkInfo.pageName || existing.pageName || null,
            };
            // Re-linking to the same companion keeps creator info; a
            // different target must start fresh.
            if (existing.id === linkInfo.id) {
                for (const k of ['creatorId', 'creatorName', 'tagline']) {
                    if (existing[k] != null) char.data.extensions.saucepan[k] = existing[k];
                }
            }
        } else {
            delete char.data.extensions.saucepan;
        }
    }

    // ── Link Stats ───────────────────────────────────────────

    async fetchLinkStats(linkInfo) {
        if (!linkInfo?.id) return null;
        try {
            const companion = await fetchSaucepanCompanion(linkInfo.id);
            if (!companion) return null;
            const chats = parseInt(companion.chat_count, 10) || 0;
            const favorites = parseInt(companion.favorite_count, 10) || 0;
            const tokens = parseInt(companion.card_token_count, 10) || 0;
            return { stat1: chats, stat2: favorites, stat3: tokens };
        } catch (e) {
            api?.debugLog?.('[SaucepanProvider] fetchLinkStats:', e.message);
            return null;
        }
    }

    // ── Remote Data ─────────────────────────────────────────

    async fetchMetadata(characterId) {
        const companion = await fetchSaucepanCompanion(characterId);
        if (!companion) return null;
        return { ...companion, id: companion.id || characterId };
    }

    async fetchRemoteCard(linkInfo) {
        if (!linkInfo?.id) return null;
        try {
            const companion = await fetchSaucepanCompanion(linkInfo.id);
            if (!companion) {
                // A null companion would build a placeholder "Unknown" card and
                // show every field as a spurious remote change.
                api?.debugLog?.('[SaucepanProvider] companion fetch failed:', linkInfo.id);
                return null;
            }
            const hit = hitFromCompanion(companion, linkInfo.id);
            const extractResult = await submitSaucepanExtraction(saucepanCompanionUrl(linkInfo.id));
            if (!extractResult.success) {
                api?.debugLog?.('[SaucepanProvider] native extraction failed:', extractResult.error);
                return null;
            }
            const result = buildV2FromSaucepan(hit, extractResult);
            if (result) {
                result._listingName = this.getListingName(hit);
                // extraction never fetches a lorebook, so character_book is unread, not empty
                result._lorebookUnavailable = true;
                // A failed companion leg means greetings, profile notes and tagline are all
                // unread, not empty; an empty remote must never propose blanking local values.
                const unavailable = new Set(protectedFields(linkInfo.capturedFields, result.data));
                if (extractResult.greetingsUnavailable) {
                    for (const f of ['first_mes', 'alternate_greetings', 'creator_notes', 'extensions.saucepan.tagline']) unavailable.add(f);
                }
                if (unavailable.size) result._unavailableFields = unavailable;
            }
            return result;
        } catch (e) {
            console.error('[SaucepanProvider] fetchRemoteCard failed:', linkInfo.id, e);
            return null;
        }
    }

    // ── Update Checking ─────────────────────────────────────
    // normalizeRemoteCard/refreshRemoteData use the ProviderBase defaults; fetchRemoteCard already
    // returns spec-v2 and extraction is always a full live run (fragments reassembled client-side,
    // batch checks 3 at a time).

    getComparableFields() {
        return [
            {
                path: 'extensions.saucepan.tagline',
                label: 'Saucepan Tagline',
                icon: 'fa-solid fa-quote-left',
                optional: true,
                group: 'tagline',
                groupLabel: 'Tagline'
            }
        ];
    }

    get supportsVersionHistory() { return false; }

    // ── Gallery ──────────────────────────────────────────────

    get supportsGallery() { return true; }

    async fetchGalleryImages(linkInfo) {
        if (!linkInfo?.id) return [];
        try {
            const companion = await fetchSaucepanCompanion(linkInfo.id);
            return extractSaucepanPortraits(companion);
        } catch (e) {
            console.error('[SaucepanProvider] fetchGalleryImages failed:', linkInfo.id, e);
            return [];
        }
    }

    // ── Character URL / Link UI ─────────────────────────────

    getCharacterUrl(linkInfo) {
        if (!linkInfo?.id) return null;
        return saucepanCompanionUrl(linkInfo.id);
    }

    getListingName(hitData) {
        return hitData?.display_name || hitData?.name || null;
    }

    openLinkUI(char) {
        CoreAPI.openProviderLinkModal?.(char);
    }

    // ── In-App Preview ───────────────────────────────────────

    get supportsInAppPreview() { return true; }

    async buildPreviewObject(char, linkInfo) {
        const charId = linkInfo?.id;
        if (!charId) return null;
        // Prefer the live companion detail (real stats, portraits, tags, image) from
        // /api/v2/companions/<id>; openPreview turns it into a full hit via hitFromCompanion.
        const companion = await fetchSaucepanCompanion(charId);
        if (companion) return { id: charId, _companion: companion };
        // Fallback to the locally-imported card when offline / the fetch fails, so the
        // preview still opens (the definition then loads live via native extraction).
        const data = char?.data || {};
        const sp = data.extensions?.saucepan || {};
        const tags = Array.isArray(data.tags)
            ? data.tags
            : (Array.isArray(char?.tags) ? char.tags : []);
        return {
            id: charId,
            name: char?.name || data.name || 'Unknown',
            description: data.creator_notes || data.description || '',
            avatar: char?.avatar
                ? `/thumbnail?type=avatar&file=${encodeURIComponent(char.avatar)}`
                : '',
            tags,
            is_nsfw: false,
            creator_name: sp.creatorName || data.creator || '',
            creator_id: sp.creatorId || '',
        };
    }

    openPreview(previewChar) {
        saucepanBrowseView.openPreview?.(previewChar);
    }

    // ── Local Import Enrichment ──────────────────────────────

    async enrichLocalImport(cardData, _fileName) {
        const ext = cardData.data?.extensions?.saucepan;
        if (ext?.id) {
            return {
                cardData,
                providerInfo: {
                    providerId: 'saucepan',
                    charId: ext.id,
                    fullPath: String(ext.id),
                    hasGallery: false,
                    avatarUrl: null,
                },
            };
        }
        return null;
    }

    // ── Authentication ──────────────────────────────────────

    get hasAuth() { return true; }
    get isAuthenticated() { return hasSaucepanToken(); }

    openAuthUI() {
        saucepanBrowseView.openAuthUI?.();
    }

    // ── Settings ────────────────────────────────────────────

    getSettings() {
        return [
            {
                key: 'saucepanToken',
                label: 'Saucepan Bearer Token',
                type: 'password',
                defaultValue: null,
                hint: 'Required for native definition extraction. Get it by logging in, or paste a token from your Saucepan session.',
                section: 'Authentication',
            },
        ];
    }

    // ── URL Handling ────────────────────────────────────────

    canHandleUrl(url) {
        if (!url) return false;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            return /^(www\.)?saucepan\.ai$/i.test(u.hostname);
        } catch {
            return false;
        }
    }

    parseUrl(url) {
        if (!url) return null;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            const match = u.pathname.match(/\/companion\/([a-f0-9-]{36})/i);
            if (match) return match[1];
        } catch { /* ignore */ }
        return null;
    }

    // ── Import Pipeline ─────────────────────────────────────

    get supportsImport() { return true; }

    /**
     * Import a companion by id via native extraction.
     * @param {string} identifier - companion UUID
     * @param {Object} [hitData] - optional pre-fetched normalized hit
     */
    async importCharacter(identifier, hitData, options = {}) {
        // Set once options.beforeWrite (a Replace's delete) has run: the write must follow.
        let committed = false;
        try {
            const charId = String(identifier);
            const companionUrl = saucepanCompanionUrl(charId);

            // Prefer a supplied hit (from the browse grid); otherwise fetch detail.
            let hit = hitData;
            let companion = null;
            if (!hit) {
                companion = await fetchSaucepanCompanion(charId);
                // hitFromCompanion is defensive and yields an "Unknown" placeholder for a null
                // companion. Extraction can still succeed here (it accepts a client-side token
                // while the proxied detail fetch relies on cl-helper's in-memory one), so
                // without this the URL-paste path imports a real body under a junk identity.
                if (!companion) throw new Error('Could not load this companion from Saucepan (check your token, then retry)');
                hit = hitFromCompanion(companion, charId);
            }

            // Capture through the user's endpoint: fills a locked definition and brings the lore.
            const captureLink = parseCaptureLink(CoreAPI.getSetting('saucepanCaptureLink'));
            const wantCapture = !!captureLink && (options.capture === true || CoreAPI.getSetting('saucepanCaptureOnImport') !== false);

            const extractResult = await submitSaucepanExtraction(companionUrl, { allowPartial: !!options.allowPartial || wantCapture });
            if (!extractResult.success) {
                throw new Error(extractResult.error || 'Saucepan extraction failed');
            }

            let capture = null;
            let captureError = '';
            if (wantCapture) {
                try {
                    const label = { setup: 'Setting up the capture...', send: 'Capturing what Saucepan sends...', separating: 'Separating the card and lore...' };
                    capture = await captureSaucepanCompanion(charId, captureLink, {
                        queries: String(CoreAPI.getSetting('saucepanCaptureQueries') || '').split('\n').map(q => q.trim()).filter(Boolean),
                        onProgress: options.onProgress ? (phase, n) => options.onProgress(phase === 'send' ? `Capturing (message ${n + 1})...` : (label[phase] || 'Capturing...'), { phase }) : undefined,
                        signal: options.signal,
                    });
                } catch (e) {
                    if (options.signal?.aborted) throw e;
                    captureError = e.message || 'capture failed';
                    console.warn('[SaucepanProvider] capture failed:', captureError);
                }
            }
            const lockedWithoutCapture = extractResult.partial && !capture;
            if (lockedWithoutCapture && !options.allowPartial) {
                throw new Error(captureError
                    ? `This companion's definition is locked, and the capture failed: ${captureError}`
                    : "This companion's definition is locked by its creator");
            }
            if (captureError) api?.showToast?.(`Saucepan capture: ${captureError}`, 'warning', 8000);

            const characterCard = buildV2FromSaucepan(hit, extractResult);
            if (!characterCard?.data) throw new Error('Failed to build character card (empty definition)');
            if (capture) {
                applySaucepanCapture(characterCard, capture, { fillDefinition: !!(extractResult.partial || extractResult.defLocked) });
                const report = captureReport(characterCard, capture, extractResult);
                api?.showToast?.(report.message, report.type, report.type === 'success' ? 6000 : 10000);
            }

            const characterName = characterCard.data.name || hit.name || 'Unnamed';

            // Ensure the saucepan extension is set.
            if (!characterCard.data.extensions) characterCard.data.extensions = {};
            characterCard.data.extensions.saucepan = {
                ...(characterCard.data.extensions.saucepan || {}),
                id: charId,
                creatorId: hit.creator_id || null,
                creatorName: hit.creator_name || null,
                pageName: this.getListingName(hit),
                linkedAt: new Date().toISOString(),
            };

            assignGalleryId(characterCard, options, api);

            // Download avatar through the proxy. The card PNG keeps this image forever,
            // so take the full variant; hit.avatar is the small one the grid renders.
            const avatarUrl = resolveSaucepanImageUrl(
                hit.avatarFull || companion?.image?.highres_url || hit.avatar || '',
            );
            let imageBuffer = null;
            if (avatarUrl) {
                try {
                    // Always a same-origin cl-helper proxy path (resolveSaucepanImageUrl),
                    // so a plain fetch suffices, no CORS fallback needed.
                    const resp = await fetch(avatarUrl);
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    imageBuffer = await resp.arrayBuffer();
                } catch (e) {
                    console.warn('[SaucepanProvider] Avatar download failed:', e.message);
                }
            }

            const hasGallery = companion ? extractSaucepanPortraits(companion).length > 0
                : (hit.portrait_count || 0) > 0;

            if (options.signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
            // Everything for the new card is in hand: only now may a Replace delete the old one,
            // and from here a cancel no longer stops the write.
            if (options.beforeWrite) {
                committed = true;
                await options.beforeWrite();
            }

            return await importFromPng({
                characterCard, imageBuffer,
                fileName: `saucepan_${slugify(characterName)}.png`,
                characterName,
                hasGallery,
                providerCharId: charId,
                fullPath: charId,
                avatarUrl: avatarUrl || null,
                api,
            });
        } catch (error) {
            // Closing the preview aborts the signal: a cancel, which callers keep quiet about.
            const cancelled = !committed && !!(error?.cancelled || options?.signal?.aborted);
            if (!cancelled) console.error(`[SaucepanProvider] importCharacter failed for ${identifier}:`, error);
            return { success: false, error: cancelled ? 'Cancelled' : error.message, cancelled };
        }
    }

    // ── Bulk Linking ────────────────────────────────────────

    get supportsBulkLink() { return true; }

    async searchForBulkLink(name, _creator) {
        if (!name?.trim()) return [];
        // Search needs a bearer (anonymous 403s); skip the doomed request when logged out.
        if (!hasSaucepanToken()) return [];
        try {
            // Locked definitions stay listed: a link is identity, not an extraction.
            const data = await searchSaucepan({ search: name.trim(), limit: 25, openDefinitionOnly: false, nsfw: true });
            const normalizedName = name.toLowerCase().trim();
            const nameWords = normalizedName.split(/\s+/).filter(w => w.length > 2);
            return (data.characters || [])
                .filter(c => {
                    const cn = (c.name || '').toLowerCase().trim();
                    const dn = (c.display_name || '').toLowerCase().trim();
                    return cn === normalizedName || cn.includes(normalizedName) || normalizedName.includes(cn)
                        || dn.includes(normalizedName) || nameWords.some(w => cn.includes(w));
                })
                .map(c => ({
                    id: c.character_id,
                    fullPath: String(c.character_id),
                    name: c.name,
                    listingName: c.display_name || c.name || '',
                    creator: c.creator_name || '',
                    avatarUrl: c.avatar || '',
                    rating: 0,
                    starCount: c.favorite_count || 0,
                    description: c.description || '',
                }));
        } catch (error) {
            console.error('[SaucepanProvider] searchForBulkLink error:', error);
            return [];
        }
    }
}

const saucepanProvider = new SaucepanProvider();
export default saucepanProvider;

// ── Window-exposed session management ───────────────────────
// The token is persisted in the 'saucepanToken' setting (what hasSaucepanToken()
// and native extraction key off) and mirrored into cl-helper's in-memory store
// for proxy auth. These are invoked by the provider's auth UI.

/** @param {{ remember?: boolean }} [opts] remember: keep the handle and password to sign in again later */
window.saucepanLogin = async (handle, password, { remember = false } = {}) => {
    if (!await checkClHelperAvailable()) {
        return { ok: false, error: 'cl-helper plugin not available' };
    }
    const data = await saucepanLogin(handle, password);
    if (data?.ok && data.token) {
        CoreAPI.setSettings({
            saucepanToken: data.token,
            saucepanHandle: handle,
            saucepanPassword: remember ? password : null,
            saucepanRememberCredentials: !!remember,
        });
    }
    return data;
};

window.saucepanSetToken = async (token) => {
    const trimmed = (token || '').trim();
    if (!trimmed) return { ok: false, error: 'Token is empty' };
    CoreAPI.setSetting('saucepanToken', trimmed);
    if (!await checkClHelperAvailable()) {
        return { ok: false, error: 'Saved locally, but cl-helper plugin not available' };
    }
    return await pushSaucepanToken(trimmed);
};

window.saucepanValidateSession = async () => {
    if (!await checkClHelperAvailable()) {
        return { valid: false, reason: 'cl-helper plugin not available' };
    }
    // Resync the persisted token first: cl-helper only holds it in memory.
    const saved = CoreAPI.getSetting('saucepanToken');
    if (saved) await pushSaucepanToken(saved); // validate reports any failure
    return await validateSaucepanSession();
};

window.saucepanClearSession = async () => {
    // Drop the persisted token even when cl-helper is unreachable, and the kept password with it,
    // or CL would sign straight back in.
    CoreAPI.setSettings({ saucepanToken: null, saucepanPassword: null });
    if (!await checkClHelperAvailable()) return false;
    return await clearSaucepanToken();
};
