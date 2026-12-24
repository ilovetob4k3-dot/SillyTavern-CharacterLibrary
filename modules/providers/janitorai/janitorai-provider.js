
import { ProviderBase } from '../provider-interface.js';
import CoreAPI from '../../core-api.js';
import { assignGalleryId, importFromPng, fetchWithProxy, slugify } from '../provider-utils.js';
import { initJanitorSession } from '../janitor-session.js';
import janitoraiBrowseView from './janitorai-browse.js';
import {
    JANITORAI_SITE_BASE,
    fetchJanitoraiCharacter,
    fetchJanitoraiCharacters,
    buildV2FromJanitorai,
    hydrateJanitoraiScripts,
    hasUnfetchedLorebook,
    extractCharacterBookFromScripts,
    resolveJanitoraiAvatarUrl,
    janitoraiCharacterUrl,
    hasHiddenDefinition,
    isLockedNoProxy,
    hasBrowserEndpoint,
    extractViaBrowser,
    testBrowserEndpoint,
    browserLogin,
    browserLogout,
    browserSetSession,
    decodeHtmlEntities,
    captureLoreViaBrowser,
    hasClosedLorebook,
    closedLorePlan,
    loreProgressText,
    publicScriptBooks,
} from './janitorai-api.js';
import { buildClosedLoreEntries, captureIncomplete, closedLoreReport } from './janitorai-lore-build.js';

/**
 * Appends recovered lorebook entries to the card's embedded book (creating it when the card had
 * only private books). Every id in the merged book ends up a unique whole number: SillyTavern keys
 * imported entries by id, so two entries sharing one (two public books that each count from 0)
 * would leave only one of them.
 */
function attachClosedLore(card, entries, name) {
    if (!entries.length) return;
    const book = card.data.character_book || {
        name: `${name} lorebook`,
        description: 'Recovered from JanitorAI by Character Library.',
        scan_depth: 4,
        token_budget: 0,
        recursive_scanning: false,
        extensions: {},
        entries: [],
    };
    const used = new Set();
    const clashing = [];
    for (const e of book.entries) {
        if (Number.isInteger(e.id) && e.id >= 0 && !used.has(e.id)) used.add(e.id);
        else clashing.push(e);
    }
    let next = used.size ? Math.max(...used) + 1 : 0;
    for (const e of clashing) e.id = next++;
    for (const e of entries) book.entries.push({ ...e, id: next++ });
    card.data.character_book = book;
}

let api = null;

// Extraction returns content client-side (no server cache to refresh), so refreshRemoteData
// hands its result to fetchRemoteCard through a one-shot map.
const _refreshedRemotes = new Map();

// Fields a hidden-definition card can't report; update check treats them as unknown.
function hiddenDefinitionFields(detail) {
    const fields = new Set(['description']);
    if (!detail?.first_message) fields.add('first_mes');
    if (!detail?.scenario) fields.add('scenario');
    if (!detail?.example_dialogs) fields.add('mes_example');
    return fields;
}


class JanitoraiProvider extends ProviderBase {

    get id() { return 'janitorai'; }
    get name() { return 'JanitorAI'; }
    get icon() { return 'fa-solid fa-broom'; }
    // The apex Cloudflare-gates /favicon.ico too; the media host serves it.
    get iconUrl() { return 'https://ella.janitorai.com/favicon.ico'; }
    get beta() { return true; }
    get disabledByDefault() { return true; }
    get enableWarning() { return 'JanitorAI only answers real browsers: Cloudflare challenges everything else. Character Library runs one for you on the machine hosting SillyTavern. Use the Test button under Settings > Online > JanitorAI to see whether that machine gets through; if it does not, point that setting at a browser running on another machine. Sign in there too, to get past the first page of results.'; }
    get minClHelperVersion() { return '1.9.0'; }
    get browseView() { return janitoraiBrowseView; }

    get linkStatFields() {
        return {
            stat1: { icon: 'fa-solid fa-comments', label: 'Chats' },
            stat2: { icon: 'fa-solid fa-envelope', label: 'Messages' },
            stat3: null,
        };
    }


    async init(coreAPI) {
        super.init(coreAPI);
        api = coreAPI;
        initJanitorSession();
        // Window bridge: library.js is a classic script and cannot import from a module.
        window.janitoraiTestBrowserEndpoint = testBrowserEndpoint;
        window.janitoraiBrowserLogin = browserLogin;
        window.janitoraiBrowserLogout = browserLogout;
        window.janitoraiBrowserSetSession = browserSetSession;
        window.janitoraiFetchCharacter = fetchJanitoraiCharacter;
    }


    get hasView() { return true; }

    renderFilterBar() { return janitoraiBrowseView.renderFilterBar(); }
    renderView() { return janitoraiBrowseView.renderView(); }
    renderModals() { return janitoraiBrowseView.renderModals(); }

    async activate(container, options = {}) {
        janitoraiBrowseView.activate(container, options);
    }

    deactivate() {
        janitoraiBrowseView.deactivate();
    }


    getLinkInfo(char) {
        if (!char) return null;
        const extensions = char.data?.extensions || char.extensions;
        const ja = extensions?.janitorai;
        if (!ja) return null;
        const id = ja.id;
        if (!id) return null;

        return {
            providerId: 'janitorai',
            id,
            fullPath: String(id),
            pageName: ja.pageName || null,
            linkedAt: ja.linkedAt || null,
        };
    }

    setLinkInfo(char, linkInfo) {
        if (!char) return;
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};

        if (linkInfo) {
            const existing = char.data.extensions.janitorai || {};
            char.data.extensions.janitorai = {
                ...existing,
                id: linkInfo.id,
                linkedAt: linkInfo.linkedAt || new Date().toISOString(),
                pageName: linkInfo.pageName || existing.pageName || null,
            };
        } else {
            delete char.data.extensions.janitorai;
        }
    }

    getListingName(hitData) {
        return hitData?.name || null;
    }


    async fetchLinkStats(linkInfo) {
        if (!linkInfo?.id) return null;
        try {
            const detail = await fetchJanitoraiCharacter(linkInfo.id);
            if (!detail) return null;
            return {
                stat1: parseInt(detail.stats?.chat, 10) || 0,
                stat2: parseInt(detail.stats?.message, 10) || 0,
                stat3: null,
            };
        } catch (e) {
            api?.debugLog?.('[JanitoraiProvider] fetchLinkStats:', e.message);
            return null;
        }
    }


    async fetchMetadata(characterId) {
        return fetchJanitoraiCharacter(characterId);
    }

    async refreshRemoteData(linkInfo, options = {}) {
        if (!linkInfo?.id) return;
        if (CoreAPI.getSetting('janitoraiExtractOnUpdate') !== true) return;
        if (!hasBrowserEndpoint()) return;
        const report = options?.onStatus;
        try {
            report?.('Extracting via browser...');
            // Short-circuits public cards helper-side after one detail fetch; only hidden
            // definitions pay the full extraction.
            const rec = await extractViaBrowser(linkInfo.id);
            if (rec?.detail) {
                _refreshedRemotes.set(linkInfo.id, {
                    detail: rec.detail,
                    definition: rec.definition || '',
                    firstMessage: rec.firstMessage || '',
                });
                report?.(rec.extracted ? 'Hidden definition recovered' : 'Definition is public');
            }
        } catch (err) {
            console.error('[JanitoraiProvider] refreshRemoteData failed, continuing without extraction:', err);
        }
    }

    async fetchRemoteCard(linkInfo) {
        if (!linkInfo?.id) return null;
        const refreshed = _refreshedRemotes.get(linkInfo.id) || null;
        if (refreshed) _refreshedRemotes.delete(linkInfo.id);
        // Null means gone (404 inside the fetch); a rate limit or block must throw, or the
        // update check reports a live card as Removed / Private.
        const detail = refreshed?.detail || await fetchJanitoraiCharacter(linkInfo.id);
        if (!detail) return null;
        await hydrateJanitoraiScripts(detail);
        const card = buildV2FromJanitorai(detail, refreshed || {});
        if (card) {
            card._listingName = this.getListingName(detail);
            // Unknown, not removed: an unreadable lorebook must not diff as deleted.
            if (hasUnfetchedLorebook(detail) || hasClosedLorebook(detail)) card._lorebookUnavailable = true;
            if (hasHiddenDefinition(detail)) {
                const fields = hiddenDefinitionFields(detail);
                if (refreshed?.definition) fields.delete('description');
                if (refreshed?.firstMessage) fields.delete('first_mes');
                if (fields.size) card._unavailableFields = fields;
            }
        }
        return card;
    }

    normalizeRemoteCard(rawData) {
        if (rawData?.spec === 'chara_card_v2') return rawData;
        const card = buildV2FromJanitorai(rawData);
        if (card && (hasUnfetchedLorebook(rawData) || hasClosedLorebook(rawData))) card._lorebookUnavailable = true;
        if (card && hasHiddenDefinition(rawData)) card._unavailableFields = hiddenDefinitionFields(rawData);
        return card;
    }

    async fetchLorebook(linkInfo) {
        if (!linkInfo?.id) return null;
        try {
            const detail = await fetchJanitoraiCharacter(linkInfo.id);
            if (!detail) return null;
            await hydrateJanitoraiScripts(detail);
            return extractCharacterBookFromScripts(detail);
        } catch (e) {
            console.error('[JanitoraiProvider] fetchLorebook failed:', linkInfo.id, e);
            return null;
        }
    }


    getComparableFields() {
        return [];
    }


    get supportsVersionHistory() { return false; }


    get supportsGallery() { return false; }


    getCharacterUrl(linkInfo) {
        if (!linkInfo?.id) return null;
        return janitoraiCharacterUrl(linkInfo.id, linkInfo.pageName || '');
    }

    openLinkUI(char) {
        CoreAPI.openProviderLinkModal?.(char);
    }

    canHandleUrl(url) {
        if (!url) return false;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            return /^(www\.)?janitorai\.com$/i.test(u.hostname);
        } catch {
            return false;
        }
    }

    parseUrl(url) {
        if (!url) return null;
        try {
            const u = new URL(url.startsWith('http') ? url : `https://${url}`);
            if (!/^(www\.)?janitorai\.com$/i.test(u.hostname)) return null;
            const match = u.pathname.match(/\/characters?\/([a-f0-9-]{36})/i);
            return match ? match[1] : null;
        } catch {
            return null;
        }
    }


    get supportsInAppPreview() { return true; }

    async buildPreviewObject(char, linkInfo) {
        const charId = linkInfo?.id;
        if (!charId) return null;

        try {
            const detail = await fetchJanitoraiCharacter(charId);
            if (detail) {
                const preview = {
                    character_id: detail.id,
                    name: detail.chat_name || detail.name,
                    listing_name: detail.name,
                    // Decode so description matches the decoded state listing rows arrive in.
                    description: decodeHtmlEntities(detail.description || ''),
                    avatar: detail.avatar,
                    tags: detail.tags || [],
                    custom_tags: detail.custom_tags || [],
                    is_nsfw: detail.is_nsfw,
                    creator_id: detail.creator_id,
                    creator_name: detail.creator_name,
                    created_at: detail.created_at,
                    chat_count: detail.stats?.chat || 0,
                    message_count: detail.stats?.message || 0,
                    total_tokens: detail.token_counts?.total_tokens || 0,
                    // Same reason as the listing normalizer: the locked-and-no-proxy notice reads
                    // this, and absent must stay distinguishable from false.
                    is_proxy_enabled: detail.is_proxy_enabled,
                };
                // The full detail rides along so the IMPORT skips its refetch; the preview
                // modal still fetches its own fresh copy.
                preview._detail = detail;
                return preview;
            }
        } catch (e) {
            console.warn('[JanitoraiProvider] buildPreviewObject failed:', e.message);
        }

        const ext = char?.data?.extensions?.janitorai || {};
        return {
            character_id: charId,
            name: char?.name || 'Unknown',
            description: ext.tagline || '',
            avatar: ext.avatar || '',
            tags: [],
            is_nsfw: false,
            creator_name: char?.data?.creator || '',
        };
    }

    openPreview(previewChar) {
        window.openJanitoraiCharPreview?.(previewChar);
    }


    async enrichLocalImport(cardData, _fileName) {
        const ext = cardData.data?.extensions?.janitorai;
        if (ext?.id) {
            return {
                cardData,
                providerInfo: {
                    providerId: 'janitorai',
                    charId: ext.id,
                    fullPath: String(ext.id),
                    hasGallery: false,
                    avatarUrl: null,
                },
            };
        }
        return null;
    }


    get supportsImport() { return true; }

    /**
     * @param {string} identifier - character UUID
     * @param {Object} [hitData] - pre-fetched listing row or detail, when the caller has one
     */
    /**
     * @param {() => Promise<void>} [options.beforeWrite] - awaited once the new card is complete, right before it
     *   is written (a Replace deletes the old character here). From then on a cancel is ignored:
     *   the write always follows, so a deleted character is always replaced.
     */
    async importCharacter(identifier, hitData, options = {}) {
        let committed = false;
        try {
            const charId = String(identifier);

            // A listing row has none of the body fields, so anything without _detail must fetch.
            // _detail is only ever assigned from a real detail fetch; do not key any check on
            // showdefinition, which listing rows also carry (always false there).
            let detail = hitData?._detail || null;
            if (!detail) detail = await fetchJanitoraiCharacter(charId);
            if (!detail) throw new Error('Could not fetch character data from JanitorAI');

            const characterName = detail.chat_name || detail.name || 'Unnamed';

            // A withheld definition withholds the opening line too; both come from one extraction.
            let definition = options?.definition || '';
            let firstMessage = options?.firstMessage || '';
            let recoveryError = '';
            const signal = options?.signal;
            // Closing the card is the reader's cancel: stop at the next step, and save nothing.
            const stopIfCancelled = () => {
                if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
            };
            // Closed lorebooks: fire them in a capture chat and rebuild what JanitorAI injects. The
            // same capture also yields a hidden card, so it stands in for the plain extraction.
            let extractedFields = {};
            let loreCapture = null;
            let loreError = '';
            if (closedLorePlan(detail).want) {
                const progress = options?.onProgress;
                try {
                    loreCapture = await captureLoreViaBrowser(charId, undefined,
                        progress ? (phase, d) => progress(loreProgressText(phase, d), { phase, detail: d, kind: 'lore' }) : undefined,
                        { signal });
                    if (!definition && hasHiddenDefinition(detail) && loreCapture?.card) {
                        definition = loreCapture.card;
                        firstMessage = loreCapture.firstMes || firstMessage;
                        extractedFields = {
                            scenario: loreCapture.scenario,
                            exampleDialogs: loreCapture.example,
                            alternateGreetings: loreCapture.alternates,
                        };
                    }
                } catch (e) {
                    if (signal?.aborted || e?.cancelled) throw e;
                    // Another capture still holds the browser (one being stopped takes a moment):
                    // importing now would leave the lorebook out, so refuse and let the user retry.
                    if (e?.status === 409) throw new Error('Another JanitorAI extraction is still running or stopping. Wait a moment, then import again.');
                    loreError = e?.message || 'capture failed';
                    console.warn('[JanitoraiProvider] closed lorebook capture failed:', loreError);
                    api?.showToast?.(`Could not capture the closed lorebook: ${loreError}`, 'warning', 7000);
                }
            }
            if (!definition && hasHiddenDefinition(detail) && isLockedNoProxy(detail)) {
                // Proxy forbidden: the prompt is never assembled where the browser can read it.
                recoveryError = 'the creator turned off proxy access, so it cannot be extracted';
                if (!options?.requireDefinition) {
                    api?.showToast?.('Imported the public parts only: the creator turned off proxy access, so the definition cannot be extracted.', 'info', 7000);
                }
            } else if (!definition && hasHiddenDefinition(detail) && hasBrowserEndpoint()) {
                try {
                    const rec = await extractViaBrowser(charId, undefined, { signal });
                    if (rec?.definition) definition = rec.definition;
                    if (rec?.firstMessage) firstMessage = rec.firstMessage;
                    extractedFields = { scenario: rec?.scenario, exampleDialogs: rec?.exampleDialogs, alternateGreetings: rec?.alternateGreetings };
                } catch (e) {
                    if (signal?.aborted || e?.cancelled) throw e;
                    recoveryError = e?.message || 'extraction failed';
                    console.warn('[JanitoraiProvider] definition recovery failed:', recoveryError);
                    if (!options?.requireDefinition) {
                        api?.showToast?.(`Could not recover the hidden definition: ${recoveryError}`, 'warning', 7000);
                    }
                }
            }
            if (options?.requireDefinition && !definition && hasHiddenDefinition(detail)) {
                if (recoveryError) throw new Error(`Hidden definition recovery failed: ${recoveryError}`);
                throw new Error(hasBrowserEndpoint()
                    ? 'Hidden definition recovery returned nothing'
                    : 'Definition is hidden and no browser endpoint is available');
            }
            stopIfCancelled();

            // a capture brings script lorebooks' source itself; without one, the import fetches it
            await hydrateJanitoraiScripts(detail, { signal, advanced: !loreCapture });
            const characterCard = buildV2FromJanitorai(detail, { definition, firstMessage, ...extractedFields });
            if (!characterCard?.data) throw new Error('Failed to build character card');

            if (loreCapture) {
                const built = await buildClosedLoreEntries(loreCapture, {
                    onProgress: options?.onProgress ? (label) => options.onProgress(label, { phase: 'rebuild' }) : undefined,
                    signal,
                });
                stopIfCancelled();
                attachClosedLore(characterCard, built.entries, characterCard.data.name);
                const incomplete = captureIncomplete(loreCapture.lorebook);
                characterCard.data.extensions.janitorai = {
                    ...(characterCard.data.extensions.janitorai || {}),
                    closedLore: {
                        capturedAt: new Date().toISOString(),
                        entries: built.entries.length,
                        rebuilt: built.mode,
                        passes: loreCapture.lorebook?.passes || 0,
                        // The capture verbatim: whatever the rebuild made of it, the text is kept.
                        raw: built.raw || undefined,
                        coverage: built.coverage === undefined ? undefined : Math.round(built.coverage * 100) / 100,
                        missed: built.missed || undefined,
                        scripts: built.scripts.length ? built.scripts : undefined,
                        incomplete: incomplete.length ? incomplete : undefined,
                        error: built.error || undefined,
                    },
                };
                const report = closedLoreReport(built, loreCapture.lorebook, { expectedClosed: hasClosedLorebook(detail) });
                if (report) api?.showToast?.(report.message, report.type, report.type === 'success' ? 6000 : 10000);
            } else if (publicScriptBooks(detail).length) {
                // No capture ran (the rebuild is off, closed lore is off, no browser) or it failed:
                // a public script lorebook's source came with the card, so it is kept all the same.
                // It is converted only where the user has both closed lore and the rebuild on.
                const convert = CoreAPI.getSetting('janitoraiClosedLore') !== false && CoreAPI.getSetting('janitoraiLoreRebuild') !== false;
                const built = await buildClosedLoreEntries({ books: publicScriptBooks(detail) }, {
                    onProgress: options?.onProgress ? (label) => options.onProgress(label, { phase: 'rebuild' }) : undefined,
                    signal, convert,
                });
                stopIfCancelled();
                attachClosedLore(characterCard, built.entries, characterCard.data.name);
                characterCard.data.extensions.janitorai = {
                    ...(characterCard.data.extensions.janitorai || {}),
                    closedLore: {
                        entries: built.entries.length,
                        rebuilt: built.mode,
                        scripts: built.scripts,
                        error: [loreError, built.error].filter(Boolean).join('; ') || undefined,
                    },
                };
                if (built.error) api?.showToast?.(`JanitorAI lorebook: ${built.error}.`, 'warning', 10000);
            } else if (loreError) {
                characterCard.data.extensions.janitorai = { ...(characterCard.data.extensions.janitorai || {}), closedLore: { error: loreError } };
            }

            characterCard.data.extensions.janitorai = {
                ...(characterCard.data.extensions.janitorai || {}),
                id: charId,
                pageName: this.getListingName(detail),
                linkedAt: new Date().toISOString(),
            };

            assignGalleryId(characterCard, options, api);

            const avatarUrl = resolveJanitoraiAvatarUrl(detail, { preferOriginal: true });
            let imageBuffer = null;
            if (avatarUrl) {
                try {
                    const resp = await fetchWithProxy(avatarUrl);
                    imageBuffer = await resp.arrayBuffer();
                } catch (e) {
                    console.warn('[JanitoraiProvider] Avatar download failed:', e.message);
                }
            }

            stopIfCancelled();
            if (options.beforeWrite) {
                committed = true;
                await options.beforeWrite();
            }
            return await importFromPng({
                characterCard,
                imageBuffer,
                fileName: `janitorai_${slugify(characterName)}.png`,
                characterName,
                hasGallery: false,
                providerCharId: charId,
                fullPath: charId,
                avatarUrl: avatarUrl || null,
                api,
            });
        } catch (error) {
            const cancelled = !committed && !!(error?.cancelled || options?.signal?.aborted);
            if (!cancelled) console.error(`[JanitoraiProvider] importCharacter failed for ${identifier}:`, error);
            return { success: false, error: cancelled ? 'Cancelled' : error.message, cancelled };
        }
    }


    getSettings() {
        return [];
    }


    get supportsBulkLink() { return true; }

    // creator arg is intentionally ignored; caller re-ranks results by content.
    async searchForBulkLink(name, creator) {
        try {
            const { characters } = await fetchJanitoraiCharacters({
                search: name,
                sort: 'relevance',
                page: 1,
                mode: CoreAPI.getSetting('janitoraiNsfw') === true ? 'all' : 'sfw',
            });
            return characters.slice(0, 15).map(hit => ({
                id: hit.character_id,
                fullPath: String(hit.character_id || ''),
                name: hit.name || 'Unnamed',
                avatarUrl: resolveJanitoraiAvatarUrl(hit, { width: 150 }) || '',
                rating: 0,
                starCount: hit.chat_count || 0,
                description: hit.description || '',
                rawDescription: hit.description || '',
                tagline: hit.description || '',
                nTokens: hit.total_tokens || 0,
                creator: hit.creator_name || '',
                slug: slugify(hit.name || ''),
            }));
        } catch (e) {
            console.error('[JanitoraiProvider] searchForBulkLink error:', e);
            return [];
        }
    }

    getResultAvatarUrl(result) {
        return result.avatarUrl || '';
    }
}

const janitoraiProvider = new JanitoraiProvider();
export default janitoraiProvider;

export { JANITORAI_SITE_BASE };
