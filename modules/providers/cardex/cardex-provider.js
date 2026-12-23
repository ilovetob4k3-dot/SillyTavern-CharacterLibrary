// cardex Provider - cardex.zip, an archive of cards from Chub, JanitorAI, Botbooru, RisuAI and more
//
// cardex serves an open JSON API (Access-Control-Allow-Origin: *), so everything runs from the
// page: search, the card's detail, its JSON download and its cover picture. A card is imported
// as cardex's own JSON (V2 or V3) embedded into the cover through importFromPng.
//
// The link keeps the slug of the version imported and the card's origin (<source>/<id>), which
// cardex keeps across versions; update checks and version history follow the origin.

import { ProviderBase } from '../provider-interface.js';
import CoreAPI from '../../core-api.js';
import { assignGalleryId, importFromPng, slugify } from '../provider-utils.js';
import cardexBrowseView from './cardex-browse.js';
import {
    CARDEX_SITE, cardexCardPageUrl, cardexSlugOf, cardexOriginOf, cardexOriginId, fetchCardexCard, fetchCardexOrigin,
    downloadCardexJson, downloadCardexPicture, CARDEX_LOREBOOK_REFUSAL,
} from './cardex-api.js';

export const CARDEX_ID = 'cardexzip';

let api = null;

// Cached detail from fetchMetadata / fetchLinkStats, reused by setLinkInfo and "View on"
let _cachedLinkNode = null;

// A re-upload still wears the namespace of the site it came from (a Chub card archived here keeps
// extensions.chub, with its expressions, related lorebooks and the like); left where it is, CL would
// link the import to that provider instead of this one. It is moved under the cardex link
// (extensions.cardexzip.foreign.<name>), so the card keeps it and the link stays cardex's.
const FOREIGN_PROVIDER_NAMESPACES = ['chub', 'janitorai', 'jannyai', 'chartavern', 'pygmalion', 'wyvern', 'datacat', 'saucepan', 'botbooru'];
function setForeignProviderNamespacesAside(card) {
    const ext = card?.data?.extensions;
    if (!ext) return null;
    const foreign = {};
    for (const ns of FOREIGN_PROVIDER_NAMESPACES) {
        if (!(ns in ext)) continue;
        foreign[ns] = ext[ns];
        delete ext[ns];
    }
    return Object.keys(foreign).length ? foreign : null;
}

// The card's tags and cardex's, once each whatever their case
function mergeTags(cardTags, siteTags) {
    const seen = new Set();
    const out = [];
    for (const t of [...(cardTags || []), ...(siteTags || [])]) {
        const s = String(t ?? '').trim();
        if (!s || seen.has(s.toLowerCase())) continue;
        seen.add(s.toLowerCase());
        out.push(s);
    }
    return out;
}

class CardexProvider extends ProviderBase {
    // ── Identity ────────────────────────────────────────────

    get id() { return CARDEX_ID; }
    get name() { return 'cardex'; }
    get icon() { return 'fa-solid fa-box-archive'; }
    get iconUrl() { return `${CARDEX_SITE}/favicon.svg`; }
    get beta() { return true; }
    get browseView() { return cardexBrowseView; }

    // ── Lifecycle ───────────────────────────────────────────

    async init(coreAPI) {
        super.init(coreAPI);
        api = coreAPI;
    }

    async activate(container, options = {}) {
        cardexBrowseView.activate(container, options);
    }

    deactivate() {
        cardexBrowseView.deactivate();
    }

    // ── View ────────────────────────────────────────────────

    get hasView() { return true; }
    renderFilterBar() { return cardexBrowseView.renderFilterBar(); }
    renderView() { return cardexBrowseView.renderView(); }
    renderModals() { return cardexBrowseView.renderModals(); }

    // ── Character Linking ───────────────────────────────────

    getLinkInfo(char) {
        if (!char) return null;
        const ns = (char.data?.extensions || char.extensions)?.[CARDEX_ID];
        const id = cardexSlugOf(ns?.id);
        if (!id) return null;
        return {
            providerId: CARDEX_ID,
            id,
            fullPath: id,
            origin: cardexOriginId(ns.origin),
            linkedAt: ns.linkedAt || null,
        };
    }

    setLinkInfo(char, linkInfo) {
        if (!char) return;
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        if (!linkInfo) {
            // unlinked, the card keeps the other sites' namespaces it came with (no id: no link)
            const foreign = char.data.extensions[CARDEX_ID]?.foreign;
            if (foreign && typeof foreign === 'object') char.data.extensions[CARDEX_ID] = { foreign };
            else delete char.data.extensions[CARDEX_ID];
            return;
        }
        const existing = char.data.extensions[CARDEX_ID] || {};
        const id = cardexSlugOf(linkInfo.id) || cardexSlugOf(linkInfo.fullPath);
        const cached = _cachedLinkNode && _cachedLinkNode.slug === id ? _cachedLinkNode : null;
        char.data.extensions[CARDEX_ID] = {
            id,
            origin: cardexOriginId(linkInfo.origin) || cached?.origin || cardexOriginId(existing.origin) || null,
            pageName: linkInfo.pageName || this.getListingName(cached) || existing.pageName || null,
            tagline: linkInfo.tagline || cached?.tagline || existing.tagline || null,
            linkedAt: linkInfo.linkedAt || new Date().toISOString(),
            // the namespaces of the sites the card came from, set aside at import
            ...(existing.foreign && typeof existing.foreign === 'object' && { foreign: existing.foreign }),
        };
    }

    getCharacterUrl(linkInfo) {
        const slug = cardexSlugOf(linkInfo?.id);
        return slug ? cardexCardPageUrl(slug) : null;
    }

    openLinkUI(char) {
        CoreAPI.openProviderLinkModal?.(char);
    }

    getListingName(hitData) { return hitData?.name || null; }

    // ── In-App Preview ──────────────────────────────────────

    get supportsInAppPreview() { return true; }

    async buildPreviewObject(char, linkInfo) {
        const cached = this.getCachedLinkNode();
        const detail = cached && cached.slug === linkInfo?.id ? cached : await this.fetchMetadata(linkInfo?.id);
        this.clearCachedLinkNode();
        return detail;
    }

    openPreview(previewChar) {
        window.openCardexCharPreview?.(previewChar);
    }

    // ── Local Import Enrichment ─────────────────────────────

    // Two kinds of card come back linkable: one CL stamped on an earlier import, and one downloaded
    // straight from cardex.zip, which carries the site's own extensions.cardex blob with the
    // origin's URL (cardex.zip/<source>/<id>). The second is linked to that origin's current
    // version, unless another provider's namespace is on it (that provider gets it instead).
    async enrichLocalImport(cardData, _fileName) {
        const ext = cardData?.data?.extensions;
        const ns = ext?.[CARDEX_ID];
        const id = cardexSlugOf(ns?.id);
        if (id) {
            return {
                cardData,
                providerInfo: { providerId: CARDEX_ID, charId: id, fullPath: id, hasGallery: false, avatarUrl: null },
            };
        }

        const siteUrl = typeof ext?.cardex?.url === 'string' ? ext.cardex.url : '';
        let sitePath = null;
        try {
            const u = new URL(siteUrl);
            if (/^(www\.)?cardex\.zip$/i.test(u.hostname)) sitePath = cardexOriginOf(decodeURIComponent(u.pathname));
        } catch { /* not a cardex download */ }
        if (!sitePath || FOREIGN_PROVIDER_NAMESPACES.some(k => ext?.[k])) return null;
        // The url is the main origin's website path; its entry in the download's own origins list
        // gives the id the origin API takes (source / that site's id)
        const source = sitePath.split('/')[0];
        const listed = (Array.isArray(ext.cardex.origins) ? ext.cardex.origins : [])
            .filter(o => o?.source === source && typeof o.id === 'string');
        const named = listed.find(o => o.current !== false) || listed[0];
        const origin = cardexOriginId(named && `${named.source}/${named.id}`) || cardexOriginId(sitePath);

        const detail = await fetchCardexOrigin(origin).catch(() => null);
        if (!detail) return null;
        ext[CARDEX_ID] = {
            id: detail.slug,
            origin,
            pageName: this.getListingName(detail),
            tagline: detail.tagline || null,
            linkedAt: new Date().toISOString(),
        };
        return {
            cardData,
            providerInfo: { providerId: CARDEX_ID, charId: detail.slug, fullPath: detail.slug, hasGallery: false, avatarUrl: detail.thumb || detail.image },
        };
    }

    // ── Remote Data ─────────────────────────────────────────

    async fetchMetadata(slug) {
        try {
            const detail = await fetchCardexCard(slug);
            if (detail) _cachedLinkNode = detail;
            return detail;
        } catch (e) {
            console.warn('[cardex] fetchMetadata failed:', slug, e.message);
            return null;
        }
    }

    // The origin's current card when the link knows its origin, else the linked slug's. An origin
    // /origins does not know (404: an id kept in a form cardex no longer takes) falls back to the
    // linked slug, and from there to the current card of the origin that slug's page names.
    async _currentDetail(linkInfo) {
        const origin = cardexOriginId(linkInfo?.origin);
        if (!origin) return fetchCardexCard(linkInfo?.id);
        try {
            return await fetchCardexOrigin(origin);
        } catch (e) {
            if (e?.status !== 404 || !cardexSlugOf(linkInfo?.id)) throw e;
        }
        const linked = await fetchCardexCard(linkInfo.id);
        if (!linked?.origin || linked.origin === origin) return linked;
        return (await fetchCardexOrigin(linked.origin).catch(() => null)) || linked;
    }

    async fetchRemoteCard(linkInfo) {
        if (!linkInfo?.id) return null;
        try {
            const detail = await this._currentDetail(linkInfo);
            if (!detail) return null;
            const card = await downloadCardexJson(detail);
            // Mirror the import exactly, or every check would flag tag and namespace diffs
            const foreign = setForeignProviderNamespacesAside(card);
            card.data.tags = mergeTags(card.data.tags, detail.tags);
            if (!card.data.creator && detail.author) card.data.creator = detail.author;
            if (detail.name) card._listingName = detail.name;
            if (!card.data.extensions) card.data.extensions = {};
            card.data.extensions[CARDEX_ID] = {
                ...(card.data.extensions[CARDEX_ID] || {}),
                tagline: detail.tagline || null,
                ...(foreign && { foreign }),
            };
            return card;
        } catch (e) {
            console.error('[cardex] fetchRemoteCard failed:', linkInfo.id, e);
            return null;
        }
    }

    normalizeRemoteCard(rawData) {
        if (!rawData) return null;
        if (rawData.data) return rawData;
        return { spec: 'chara_card_v2', spec_version: '2.0', data: rawData };
    }

    getComparableFields() {
        return [{
            path: `extensions.${CARDEX_ID}.tagline`,
            label: 'cardex Tagline',
            icon: 'fa-solid fa-quote-left',
            optional: true,
            group: 'tagline',
            groupLabel: 'Tagline',
        }];
    }

    // ── Link Stats ──────────────────────────────────────────

    get linkStatFields() {
        return {
            stat1: { icon: 'fa-solid fa-fire', label: 'Popularity' },
            stat2: { icon: 'fa-solid fa-code-branch', label: 'Versions' },
            stat3: { icon: 'fa-solid fa-coins', label: 'Tokens' },
        };
    }

    async fetchLinkStats(linkInfo) {
        if (!linkInfo?.id) return null;
        const detail = await this.fetchMetadata(linkInfo.id);
        if (!detail) return null;
        return { stat1: detail.popularity ?? 0, stat2: detail.versions.length || 1, stat3: detail.tokens ?? 0 };
    }

    getCachedLinkNode() { return _cachedLinkNode; }
    clearCachedLinkNode() { _cachedLinkNode = null; }

    // ── Version History: cardex keeps every upload of an origin ──

    get supportsVersionHistory() { return true; }

    async fetchVersionList(linkInfo) {
        const detail = await this._currentDetail(linkInfo).catch(() => null);
        if (!detail) return [];
        return detail.versions.map(v => ({
            ref: v.slug,
            date: v.from || '',
            message: v.current ? 'Current on cardex' : (v.slug === linkInfo?.id ? 'The version you imported' : ''),
            author: detail.author || '',
        }));
    }

    // Flat card fields (unwrapped), like the other providers
    async fetchVersionData(linkInfo, ref) {
        const detail = await fetchCardexCard(ref).catch(() => null);
        if (!detail) return null;
        const card = await downloadCardexJson(detail).catch(() => null);
        return card?.data || null;
    }

    get remoteVersionLabel() { return 'cardex Current'; }

    // ── URL Handling ────────────────────────────────────────

    canHandleUrl(url) {
        if (!url) return false;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            return /^(www\.)?cardex\.zip$/i.test(u.hostname) && /^\/c\/[^/]+\/?$/.test(u.pathname);
        } catch {
            return false;
        }
    }

    parseUrl(url) {
        if (!url) return null;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            const m = u.pathname.match(/^\/c\/([^/]+)\/?$/);
            return m ? cardexSlugOf(decodeURIComponent(m[1])) : null;
        } catch {
            return null;
        }
    }

    // ── Bulk Linking ────────────────────────────────────────

    get supportsBulkLink() { return false; }

    // ── Import Pipeline ─────────────────────────────────────

    get supportsImport() { return true; }

    /**
     * Everything an import needs from cardex, read before anything local changes: the card's
     * detail, its JSON and its picture. A lorebook is refused here, before any download.
     * The browse view's Replace calls this first and deletes the old character only once it has it.
     * @param {string} identifier - a cardex slug
     * @param {Object} [hitData] - the grid row or the preview's full detail
     * @returns {Promise<{slug: string, detail: Object, characterCard: Object, imageBuffer: ArrayBuffer|null}>}
     */
    async prepareImport(identifier, hitData, options = {}) {
        const slug = cardexSlugOf(identifier);
        if (!slug) throw new Error(`"${identifier}" is not a cardex card`);
        options.onProgress?.('Reading the card on cardex');
        const detail = hitData?.jsonUrl && hitData.slug === slug ? hitData : await fetchCardexCard(slug);
        if (!detail) throw new Error('cardex does not know this card');
        if (detail.kind === 'lorebook') throw new Error(CARDEX_LOREBOOK_REFUSAL);

        // One after the other: cardex refuses a download asked right on top of another
        options.onProgress?.('Downloading the card');
        const characterCard = await downloadCardexJson(detail);
        options.onProgress?.('Downloading the picture');
        const imageBuffer = await downloadCardexPicture(detail).catch(() => null);
        return { slug, detail, characterCard, imageBuffer };
    }

    /**
     * @param {string} identifier - a cardex slug (from parseUrl or the grid)
     * @param {Object} [hitData] - the grid row or the preview's full detail
     * @param {Object} [options] - options.prepared: what prepareImport read for this slug
     */
    async importCharacter(identifier, hitData, options = {}) {
        try {
            const given = options.prepared;
            const { slug, detail, characterCard, imageBuffer } = given && given.slug === cardexSlugOf(identifier)
                ? given : await this.prepareImport(identifier, hitData, options);

            const foreign = setForeignProviderNamespacesAside(characterCard);
            characterCard.data.tags = mergeTags(characterCard.data.tags, detail.tags);
            if (!characterCard.data.creator && detail.author) characterCard.data.creator = detail.author;
            if (!characterCard.data.extensions) characterCard.data.extensions = {};
            characterCard.data.extensions[CARDEX_ID] = {
                id: slug,
                origin: detail.origin || null,
                pageName: this.getListingName(detail),
                tagline: detail.tagline || null,
                linkedAt: new Date().toISOString(),
                ...(foreign && { foreign }),
            };

            assignGalleryId(characterCard, options, api);

            const characterName = characterCard.data.name || detail.name || `cardex_${slug}`;
            const result = await importFromPng({
                characterCard,
                imageBuffer,
                fileName: `cardex_${slugify(characterName)}.png`,
                characterName,
                hasGallery: false,
                providerCharId: slug,
                fullPath: slug,
                avatarUrl: detail.thumb || detail.image,
                api,
            });
            if (result?.success && !imageBuffer) {
                CoreAPI.showToast?.(`"${characterName}" was imported without its picture; cardex did not send one`, 'warning');
            }
            if (result?.success && detail.fileKind === 'charx' && detail.assetCount > 0) {
                CoreAPI.showToast?.(`"${characterName}" came with ${detail.assetCount} bundled assets on cardex; only the card and its picture were imported`, 'info');
            }
            return result;
        } catch (error) {
            console.error(`[cardex] importCharacter failed for ${identifier}:`, error);
            return { success: false, error: error.message };
        }
    }
}

const cardexProvider = new CardexProvider();
export default cardexProvider;
