// Rebuilds captured closed-lorebook text (and advanced JavaScript lorebooks) into SillyTavern
// World Info entries with the user's own LLM connection.
//
// Ported from Glaze (hydall/Glaze, AGPL-3.0), janitor_lorebook_rebuilder.dart, itself a port of
// JAR's extract.js and the SillyTavern janitor-lorebook extension's buildWithActiveLLM. The prompts
// are Glaze's, unchanged.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import CoreAPI from '../../core-api.js';

export const LOREBOOK_SYSTEM_PROMPT = `You reconstruct a SillyTavern World Info (lorebook) from raw text.

You are given text extracted from an LLM chat prompt: one or more lorebook entries a
roleplay platform injected because their trigger keywords matched. The character card and
user persona have already been removed; what remains is lorebook entry bodies concatenated
together (often separated by blank lines). You may also be given the character card and a
catalog/world description as CONTEXT — use those ONLY to infer better keys, never output
them as entries.

Your job:
1. Split the text into discrete, self-contained World Info entries. Each coherent block
   about one topic (a person, place, faction, item, rule, lore fact) is one entry. Do NOT
   merge unrelated topics; do NOT split a single topic across entries.
2. For each entry write:
   - "content": the entry body, faithful to the source.
   - "key": array of primary trigger keywords/phrases (names, aliases, places, distinctive
     nouns), inferred from the content and the provided context.
   - "keysecondary": optional array of secondary keywords (else []).
   - "comment": a short title (the topic name).
   - "order": optional integer insertion order; default 100.
3. Output ONLY a JSON object:
   { "entries": [ { "comment": "...", "key": ["..."], "keysecondary": [], "content": "...", "order": 100 }, ... ] }
No markdown, no prose, no code fences — JSON only.`;

export const LOREBOOK_SYSTEM_PROMPT_JS = `You reconstruct a SillyTavern World Info (lorebook) from JavaScript source.

You are given the JavaScript source of a JanitorAI "advanced" / Nine API lorebook script. It
typically defines an array of lore entries (often \`const loreEntries = [ ... ]\`), where each
entry is an object with fields such as \`keywords\`/\`keys\`/\`keysRaw\`, \`content\`, \`personality\`,
\`scenario\`, \`name\`/\`title\`/\`category\`, \`constant\`, \`priority\`/\`insertion_order\`, and an
optional \`filters.notWith\` (secondary "not with" keywords). Some scripts assemble entries
with code; recover the resulting lore regardless.

You may also be given the character card and a catalog/world description as CONTEXT — use
those ONLY to infer better keys, never output them as entries.

Your job:
1. Recover every distinct lore entry the script defines. Do NOT invent entries the script
   does not contain; do NOT merge unrelated entries or split a single entry.
2. For each entry write:
   - "content": the entry body. If an entry has no \`content\` but has \`personality\` and/or
     \`scenario\`, combine those into the content.
   - "key": array of primary trigger keywords (from \`keywords\`/\`keys\`/\`keysRaw\`).
   - "keysecondary": secondary keywords (e.g. from \`filters.notWith\`), else [].
   - "comment": a short title (from \`name\`/\`title\`/\`category\`).
   - "order": optional integer insertion order (from \`priority\`/\`insertion_order\`); default 100.
3. Output ONLY a JSON object:
   { "entries": [ { "comment": "...", "key": ["..."], "keysecondary": [], "content": "...", "order": 100 }, ... ] }
No markdown, no prose, no code fences — JSON only.`;

const CONTEXT_INTROS = {
    card: 'CONTEXT — the character card these entries accompany. Use it ONLY to infer better trigger keys and resolve names/aliases. Do NOT output any of this card text as entries:',
    catalog: 'CONTEXT — the public catalog description for this character as shown on the site (setting, place and faction names). Use it ONLY to infer better trigger keys. Do NOT output any of this as entries:',
    scenario: 'CONTEXT — the scenario / setup for this roleplay. Use it ONLY to infer better trigger keys (names, places, situations). Do NOT output any of this as entries:',
    greetings: "CONTEXT — the character's opening message(s) / greeting(s). Use them ONLY to infer better trigger keys (names, places, items mentioned). Do NOT output any of this as entries:",
    lorebookDescs: 'CONTEXT — the public descriptions of lorebooks attached to this character (titles and descriptions only — the lorebook contents themselves are NOT included here). Use them ONLY to infer better trigger keys. Do NOT output any of this as entries:',
    extra: 'CONTEXT — additional notes provided by the user (names, aliases, setting details). Use it ONLY to infer better trigger keys. Do NOT output any of this as entries:',
};

/** Glaze's build prompt: a system prompt plus one user message of context blocks and the text. */
export function buildLorebookMessages(text, context = {}, { fromJs = false } = {}) {
    const parts = [];
    for (const key of Object.keys(CONTEXT_INTROS)) {
        const value = String(context[key] || '').trim();
        if (value) parts.push(`${CONTEXT_INTROS[key]}\n\n${value}`);
    }
    parts.push(fromJs
        ? `JavaScript lorebook source to convert into entries:\n\n${text}`
        : `Raw lorebook text to convert into entries:\n\n${text}`);
    return [
        { role: 'system', content: fromJs ? LOREBOOK_SYSTEM_PROMPT_JS : LOREBOOK_SYSTEM_PROMPT },
        { role: 'user', content: parts.join('\n\n---\n\n') },
    ];
}

/** About 3.5 characters a token; only sizes requests, so rough is fine. */
const estimateTokens = (t) => Math.ceil(String(t || '').length / 3.5);

const splitBlocks = (text) => String(text || '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);

/** Packs entry blocks into pieces of at most `maxTokens`, never cutting a block if it fits. */
export function chunkLorebookText(text, maxTokens) {
    const chunks = [];
    let current = [];
    let size = 0;
    const push = (piece) => {
        const t = estimateTokens(piece);
        if (size > 0 && size + t > maxTokens) { chunks.push(current.join('\n\n')); current = []; size = 0; }
        current.push(piece);
        size += t;
    };
    for (const block of splitBlocks(text)) {
        if (estimateTokens(block) <= maxTokens) { push(block); continue; }
        // One oversized entry: cut on lines, then by length.
        let buf = '';
        for (const line of block.split('\n')) {
            const pieces = estimateTokens(line) > maxTokens
                ? line.match(new RegExp(`[\\s\\S]{1,${Math.max(1, Math.floor(maxTokens * 3.5))}}`, 'g')) || []
                : [line];
            for (const p of pieces) {
                if (buf && estimateTokens(buf + '\n' + p) > maxTokens) { push(buf); buf = ''; }
                buf = buf ? `${buf}\n${p}` : p;
            }
        }
        if (buf) push(buf);
    }
    if (current.length) chunks.push(current.join('\n\n'));
    return chunks;
}

function stripFences(text) {
    let t = String(text || '').trim();
    const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
    if (fence) t = fence[1].trim();
    const first = t.search(/[[{]/);
    const last = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (first >= 0 && last > first) t = t.slice(first, last + 1);
    return t;
}

function coerceEntries(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.entries)) return parsed.entries;
        if (parsed.entries && typeof parsed.entries === 'object') return Object.values(parsed.entries);
        if (Array.isArray(parsed.lorebook)) return parsed.lorebook;
    }
    return [];
}

const asKeys = (v) => (Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []))
    .map(x => String(x).trim()).filter(Boolean);

/** One raw model entry as a V2 character_book entry. */
function toBookEntry(raw, id, tag) {
    const keys = asKeys(raw.key ?? raw.keys ?? raw.keywords);
    const secondary = asKeys(raw.keysecondary ?? raw.secondary_keys ?? raw.keySecondary);
    const order = [raw.order, raw.priority, raw.insertion_order].find(v => typeof v === 'number') ?? 100;
    const comment = String(raw.comment ?? raw.title ?? raw.name ?? raw.category ?? `Entry ${id}`).trim();
    return {
        id,
        keys,
        secondary_keys: secondary,
        comment,
        name: comment,
        content: String(raw.content ?? raw.text ?? '').trim(),
        constant: raw.constant === true,
        selective: secondary.length > 0,
        insertion_order: order,
        enabled: true,
        position: 'before_char',
        case_sensitive: false,
        priority: 10,
        extensions: { janitorai_source: tag },
    };
}

/** Parses a model reply into raw entries; throws when there is nothing usable. */
export function parseLorebookReply(reply) {
    let parsed;
    try { parsed = JSON.parse(stripFences(reply)); } catch {
        throw new Error('The model did not answer with JSON.');
    }
    const entries = coerceEntries(parsed).filter(e => e && typeof e === 'object' && String(e.content ?? e.text ?? '').trim());
    if (!entries.length) throw new Error('The model answered with no entries.');
    return entries;
}

/** Resolves the connection CL's other AI features use: the selected profile, else the active one. */
async function llmTarget() {
    const s = await CoreAPI.getLlmSettings();
    if (s?.error) throw new Error('Could not read the SillyTavern connection settings.');
    const profile = (s.profiles || []).find(p => p.id === s.selectedProfileId) || null;
    if (!profile && !s.activeSource) {
        throw new Error('No Chat Completion connection is selected in SillyTavern.');
    }
    return { profile, activeSource: s.activeSource, activeModel: s.activeModel, activePreset: s.activePreset };
}

/**
 * Rebuilds `text` into entries. A request that comes back truncated or unparseable is split in
 * half and retried, down to single entry blocks.
 * @param {string} text
 * @param {Object} context - card, catalog, scenario, greetings, lorebookDescs, extra
 * @param {Object} [opts]
 * @param {boolean} [opts.fromJs]
 * @param {string} [opts.tag] - provenance written into each entry's extensions
 * @param {(done: number, total: number) => void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<Object[]>} raw model entries
 */
export async function rebuildWithLlm(text, context = {}, { fromJs = false, onProgress, signal } = {}) {
    const target = await llmTarget();
    const maxTokens = Number(CoreAPI.getSetting('janitoraiLoreMaxTokens')) || 8192;
    // Prompt and reply are about the same size; leave the reply room inside max_tokens.
    const chunkTokens = Math.max(1500, Math.floor(maxTokens * 0.7));
    const queue = fromJs ? [String(text)] : chunkLorebookText(text, chunkTokens);
    const out = [];
    let done = 0;
    let total = queue.length;
    while (queue.length) {
        if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
        onProgress?.(done, total);
        const piece = queue.shift();
        try {
            const reply = await CoreAPI.callLLM(buildLorebookMessages(piece, context, { fromJs }), {
                ...target,
                temperature: 0.2,
                maxTokens,
                signal,
                checkFinishReason: true,
                debugTag: 'JanitorLore',
            });
            out.push(...parseLorebookReply(reply));
            done++;
        } catch (e) {
            if (e?.isCancelled || signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
            const blocks = splitBlocks(piece);
            const retryable = /truncated|JSON|no entries/i.test(e?.message || '');
            if (!fromJs && retryable && blocks.length > 1) {
                const mid = Math.ceil(blocks.length / 2);
                queue.unshift(blocks.slice(0, mid).join('\n\n'), blocks.slice(mid).join('\n\n'));
                total += 1;
                continue;
            }
            throw e;
        }
    }
    onProgress?.(total, total);
    return out;
}

/** The captured text as keyless entries, switched off: kept, but never injected by surprise. */
export function rawEntries(text) {
    return splitBlocks(text).map((content, i) => ({ comment: `Recovered entry ${i + 1} (add keys)`, key: [], content, enabled: false }));
}

// Coverage is measured on words, so reordering, retitling and re-splitting cost nothing, while an
// entry the model left out or cut short shows up as words that never came back.
// Scripts written without spaces: a run of them is one "word" however long, and a rebuild that adds
// a comma splits it, so such runs count as overlapping character pairs instead.
const UNSPACED = String.raw`\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}`;
const UNSPACED_RUN = new RegExp(`^[${UNSPACED}]+$`, 'u');
const PIECES = new RegExp(`[${UNSPACED}]+|[[\\p{L}\\p{N}\\p{M}]--[${UNSPACED}]]+`, 'gv');

function wordsOf(t) {
    const out = [];
    for (const piece of String(t || '').toLowerCase().match(PIECES) || []) {
        if (!UNSPACED_RUN.test(piece)) { out.push(piece); continue; }
        const chars = [...piece];
        if (chars.length === 1) out.push(piece);
        for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
    }
    return out;
}

function countWords(texts) {
    const counts = new Map();
    for (const t of texts) for (const w of wordsOf(t)) counts.set(w, (counts.get(w) || 0) + 1);
    return counts;
}

/** Share (0..1) of the captured text's words that the entries give back. */
export function textCoverage(text, entries) {
    const want = countWords([text]);
    const have = countWords(entries.map(e => `${e.comment || ''} ${e.content || ''}`));
    let total = 0;
    let covered = 0;
    for (const [w, n] of want) { total += n; covered += Math.min(n, have.get(w) || 0); }
    return total ? covered / total : 1;
}

/** Below this the rebuild clearly lost text (a faithful one loses only headings and punctuation). */
const COVERAGE_WARN = 0.85;

/** The captured blocks most of whose distinct words appear in no entry: left out or cut short. */
function missedBlocks(text, entries) {
    const have = countWords(entries.map(e => `${e.comment || ''} ${e.content || ''}`));
    return splitBlocks(text).filter((block) => {
        const distinct = [...new Set(wordsOf(block))];
        if (!distinct.length) return false;
        return distinct.filter(w => have.has(w)).length / distinct.length < 0.5;
    });
}

/**
 * Builds the closed-lorebook entries for an imported card, and the advanced (JavaScript) books'
 * entries. Rebuilds with the LLM when the setting allows; falls back to raw, switched-off entries.
 * Nothing captured is lost: `raw` is the captured text verbatim, every script book's source comes
 * back in `scripts`, blocks a rebuild left out are added switched off, and a script book that is
 * not converted is kept as one switched-off entry holding its source.
 * @returns {Promise<{entries: Object[], mode: string, error?: string, raw: string, coverage?: number,
 *   missed: number, scripts: Array<{title: string, description: string, source: string, converted: boolean}>}>}
 */
export async function buildClosedLoreEntries(capture, { onProgress, signal, convert } = {}) {
    // `convert: false` keeps every source as it is, whatever the rebuild setting says
    const useLlm = convert ?? CoreAPI.getSetting('janitoraiLoreRebuild') !== false;
    const context = { ...(capture?.context || {}), extra: CoreAPI.getSetting('janitoraiLoreExtra') || '' };
    const entries = [];
    const errors = [];
    const scripts = [];
    let mode = 'none';
    let coverage;
    let missed = 0;
    const text = capture?.lorebook?.text || '';
    let nextId = 0;
    const add = (list, tag, rawDisabled = false) => {
        for (const raw of list) {
            const e = toBookEntry(raw, nextId++, tag);
            if (rawDisabled || raw.enabled === false) e.enabled = false;
            if (e.content) entries.push(e);
        }
    };
    const keepSource = (book) => add([{
        comment: `Script lorebook "${book.title || 'Untitled'}" (JavaScript source, not converted)`,
        key: [], content: book.jsSource, enabled: false,
    }], `script-source:${book.title || ''}`, true);

    if (text.trim()) {
        if (useLlm) {
            try {
                const rebuilt = await rebuildWithLlm(text, context, {
                    onProgress: (d, t) => onProgress?.(`Rebuilding the closed lorebook with your LLM (${Math.min(d + 1, t)}/${t})...`),
                    signal,
                });
                const before = entries.length;
                add(rebuilt, 'closed');
                mode = 'llm';
                const closed = entries.slice(before);
                coverage = textCoverage(text, closed);
                if (coverage < COVERAGE_WARN) {
                    const left = missedBlocks(text, closed);
                    missed = left.length;
                    add(left.map((content, i) => ({ comment: `Left out by the rebuild ${i + 1} (add keys)`, key: [], content })), 'closed-missed', true);
                }
            } catch (e) {
                if (e?.cancelled) throw e;
                errors.push(`the rebuild failed (${e.message}), so the captured text was kept as switched-off entries: add keys to use them`);
                add(rawEntries(text), 'closed-raw', true);
                mode = 'raw';
            }
        } else {
            add(rawEntries(text), 'closed-raw', true);
            mode = 'raw';
        }
    }

    for (const book of (capture?.books || [])) {
        if (!book?.jsSource) continue;
        const kept = { title: String(book.title || ''), description: String(book.description || ''), source: String(book.jsSource), converted: false };
        scripts.push(kept);
        if (!useLlm) {
            errors.push(`"${kept.title}" is a script lorebook: its source is kept as a switched-off entry; turn on the LLM rebuild to convert it`);
            keepSource(book);
            continue;
        }
        try {
            onProgress?.(`Converting the "${book.title}" script lorebook with your LLM...`);
            add(await rebuildWithLlm(book.jsSource, { ...context, lorebookDescs: book.description || '' }, { fromJs: true, signal }), `script:${book.title}`);
            kept.converted = true;
            if (mode === 'none') mode = 'llm';
        } catch (e) {
            if (e?.cancelled) throw e;
            errors.push(`"${kept.title}" could not be converted (${e.message}); its source is kept as a switched-off entry`);
            keepSource(book);
        }
    }
    return { entries, mode, error: errors.join('; ') || undefined, raw: text, coverage, missed, scripts };
}

/** cl-helper 1.14+: why a capture may hold less than the book. Absent from older cl-helper. */
export function captureIncomplete(lorebook) {
    return (Array.isArray(lorebook?.incomplete) ? lorebook.incomplete : [])
        .filter(x => x && typeof x === 'object')
        .map(x => ({ reason: String(x.reason || ''), detail: String(x.detail || x.reason || '') }));
}

/**
 * The import's one message about the closed lorebook.
 * @param {Object} built - buildClosedLoreEntries' result
 * @param {Object} lorebook - the capture's lorebook object
 * @param {{expectedClosed: boolean}} opts - the card has a closed lorebook (not just a script one)
 * @returns {{type: string, message: string}|null}
 */
export function closedLoreReport(built, lorebook, { expectedClosed = false } = {}) {
    const incomplete = captureIncomplete(lorebook);
    const why = incomplete.length ? `The capture is incomplete: ${incomplete.map(x => x.detail).join('; ')}.` : '';
    const n = built.entries.length;
    if (expectedClosed && !String(built.raw || '').trim()) {
        const message = ['Lorebook: the capture fired none of the closed lorebook\'s entries, so it is not in the card.',
            why,
            'Entries fire on their trigger words: add names or places from the lorebook under Settings > Online > JanitorAI > Extra trigger words (or add the greetings or lorebook descriptions to the trigger message there), then import again.',
            built.error ? `Also: ${built.error}.` : ''].filter(Boolean).join(' ');
        return { type: built.error ? 'warning' : 'info', message };
    }
    const issues = [];
    if (built.coverage !== undefined && built.coverage < COVERAGE_WARN) {
        const pct = Math.round(built.coverage * 100);
        issues.push(built.missed
            ? `your model's entries cover only about ${pct}% of the captured text, so the ${built.missed} block${built.missed === 1 ? '' : 's'} it left out ${built.missed === 1 ? 'was' : 'were'} added switched off`
            : `your model's entries cover only about ${pct}% of the captured text; the full capture is kept with the card`);
    }
    if (built.error) issues.push(built.error);
    if (!issues.length && !why) {
        if (!n) return null;
        return { type: 'success', message: `Recovered ${n} lorebook entr${n === 1 ? 'y' : 'ies'}${built.mode === 'raw' ? ' (raw, switched off: add keys to use them)' : ''}` };
    }
    const on = built.entries.filter(e => e.enabled !== false).length;
    const off = n - on;
    const counts = `Lorebook: ${on} entr${on === 1 ? 'y' : 'ies'} on${off ? `, ${off} switched off` : ''}.`;
    const said = issues.join('; ');
    return { type: 'warning', message: [counts, said ? `${said[0].toUpperCase()}${said.slice(1)}.` : '', why].filter(Boolean).join(' ') };
}
