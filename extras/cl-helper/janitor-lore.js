// Closed-lorebook recovery for JanitorAI: the pure, deterministic half.
//
// A port of Glaze's (hydall/Glaze, AGPL-3.0) janitor_separate.dart, janitor_field_diff.dart,
// janitor_lore_budget.dart and greeting_normalizer.dart, which themselves port JAR and the
// SillyTavern `janitor-lorebook` plugin's separate.cjs. Same inputs give the same outputs; the
// tests in janitor-lore.test.mjs are ported from Glaze's own.
//
// What it does: JanitorAI assembles the whole prompt for a generation, and in proxy mode hands it
// back to the browser. That prompt carries the hidden card and every lorebook entry whose keys the
// recent chat matched. This module takes captured prompts apart: card, user persona, scenario,
// example dialogue, and the injected lore that is left over.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// ---------------------------------------------------------------------------------- reading

const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();

/** The role:system content of a captured generateAlpha payload, or ''. */
export function getSystemContent(payload) {
    const msgs = payload?.messages;
    if (!Array.isArray(msgs)) return '';
    for (const m of msgs) {
        if (m && m.role === 'system' && typeof m.content === 'string') return m.content;
    }
    return '';
}

function lastUserContent(payload) {
    const msgs = payload?.messages;
    if (!Array.isArray(msgs)) return '';
    for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m && m.role === 'user') return typeof m.content === 'string' ? m.content : '';
    }
    return '';
}

const LEADING_CONTEXT = /^\s*<context>\s*([\s\S]*?)\s*<\/context>/i;

/** Lore JanitorAI put at the start of the latest user turn, inside a leading <context> block. */
export function getUserContext(payload) {
    const m = LEADING_CONTEXT.exec(lastUserContent(payload));
    return m ? m[1].trim() : '';
}

// The "." probe's history line, folded into the trigger's user turn ahead of it.
const NEUTRAL_HISTORY_LINE = /(?:^|\n)(?:[^\n]{1,100}:)?[ \t]*\.[ \t]*$/;
// JanitorAI's banned-words note: account configuration, not lore.
const BAD_WORDS_NOTE = /^SYSTEM NOTE: Do not include the following words\/phrases in your output under any circumstances: "[^"\n]*"(?:, "[^"\n]*")*$/;

/**
 * Everything JanitorAI added around `submitted` in the latest user turn, or null when the
 * submitted text is not found exactly once (then the caller falls back to getUserContext).
 */
export function getUserAdditions(payload, submitted) {
    const needle = String(submitted || '').trim();
    if (!needle) return null;
    const content = lastUserContent(payload);
    const pos = content.indexOf(needle);
    if (pos < 0 || pos !== content.lastIndexOf(needle)) return null;
    let before = content.slice(0, pos).trimEnd();
    before = before.replace(NEUTRAL_HISTORY_LINE, '');
    const after = content.slice(pos + needle.length).trim();
    return [before.trim(), ...(BAD_WORDS_NOTE.test(after) ? [] : [after])].filter(Boolean).join('\n\n');
}

/** The lore JanitorAI injected into the latest user turn, unwrapped from <context>. */
export function userTurnLore(payload, submitted = '') {
    const additions = getUserAdditions(payload, submitted);
    if (additions === null) return getUserContext(payload);
    return additions.replace(LEADING_CONTEXT, (_m, inner) => inner).trim();
}

// ---------------------------------------------------------------------------------- wrappers

const LEADING_JAILBREAK = /^\s*(?:\[[^\]]*\]\s*)+/;
const PERSONA_BLOCK = /<[^<>\n]*?Persona>[\s\S]*?<\/[^<>\n]*?Persona>/gi;
const SCENARIO_BLOCK = /<Scenario>[\s\S]*?<\/Scenario>/gi;
const EXAMPLE_BLOCK = /<Example[^<>\n]*>[\s\S]*?<\/Example[^<>\n]*>/gi;

/** Removes the jailbreak prefix and the persona/scenario/example blocks, recording each. */
export function stripWrappers(text) {
    const removed = [];
    let out = String(text || '');
    out = out.replace(LEADING_JAILBREAK, (m) => {
        const t = m.trim();
        if (t) removed.push({ label: 'jailbreak', text: t });
        return '';
    });
    out = out.replace(PERSONA_BLOCK, (block) => {
        removed.push({ label: /^<\s*userpersona/i.test(block) ? 'userPersona' : 'card', text: block });
        return '\n';
    });
    out = out.replace(SCENARIO_BLOCK, (block) => { removed.push({ label: 'scenario', text: block }); return '\n'; });
    out = out.replace(EXAMPLE_BLOCK, (block) => { removed.push({ label: 'example', text: block }); return '\n'; });
    return { out, removed };
}

/** Drops lines (>= 12 chars, normalised) that also appear in the known card. */
function subtractKnownCard(text, knownCard) {
    if (!String(knownCard || '').trim()) return { out: text, removed: [] };
    const known = new Set();
    for (const line of knownCard.split('\n')) {
        const n = norm(line);
        if (n.length >= 12) known.add(n);
    }
    const removed = [];
    const kept = [];
    for (const line of text.split('\n')) {
        const n = norm(line);
        if (n.length >= 12 && known.has(n)) removed.push(line);
        else kept.push(line);
    }
    return { out: kept.join('\n'), removed };
}

/**
 * A regex source matching `needle` literally, except that any whitespace run matches any other
 * and quote, apostrophe and dash variants match each other (the server rewrites those freely).
 */
export function loosePattern(needle) {
    return String(needle)
        .replace(/[.*+?^${}()|[\]\\]/g, (m) => `\\${m}`)
        .replace(/\s+/g, '\\s+')
        .replace(/['‘’ʼ]/g, "['‘’ʼ]")
        .replace(/["“”]/g, '["“”]')
        .replace(/[-–—]/g, '[-–—]');
}

/** Cuts the verbatim content of the character's PUBLIC lorebook entries out of `text`. */
function stripPublicEntries(text, publicContents) {
    if (!publicContents?.length) return { out: text, removed: [] };
    let out = text;
    const removed = [];
    for (const content of publicContents) {
        const needle = String(content || '').trim();
        if (needle.length < 12) continue;
        let re;
        try { re = new RegExp(loosePattern(needle), 'gi'); } catch { continue; }
        out = out.replace(re, (m) => { removed.push(m); return '\n'; });
    }
    return { out, removed };
}

const tidy = (text) => String(text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** `text` without the public entries, gaps tidied. */
export function withoutPublicEntries(text, publicContents) {
    return publicContents?.length ? tidy(stripPublicEntries(text, publicContents).out) : text;
}

/** Splits isolated lore into entry blocks on blank lines. */
export function splitEntries(text) {
    return String(text || '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
}

/** Joins lore from several captures, each block once, in first-seen order. */
export function mergeLorebookTexts(texts) {
    const seen = new Set();
    const blocks = [];
    for (const text of texts) {
        for (const block of splitEntries(text)) {
            const key = norm(block);
            if (!seen.has(key)) { seen.add(key); blocks.push(block); }
        }
    }
    return blocks.join('\n\n');
}

/** The character card: inner of <Name's Persona>, never the user persona. */
export function extractCard(payload) {
    const sys = getSystemContent(payload);
    const re = /<([^<>\n]*?)Persona>([\s\S]*?)<\/[^<>\n]*?Persona>/gi;
    let m;
    while ((m = re.exec(sys))) {
        if (/^\s*user/i.test(m[1])) continue;
        return m[2].trim();
    }
    return '';
}

/** The character name from the persona tag (`<Name's Persona>`). */
export function extractCharName(payload) {
    const m = /<([^<>\n]*?)Persona>/i.exec(getSystemContent(payload));
    if (m) {
        const name = m[1].replace(/['’]s\s*$/i, '').trim();
        if (name.toLowerCase() !== 'user') return name;
    }
    return '';
}

export function extractScenario(payload) {
    const m = /<Scenario>([\s\S]*?)<\/Scenario>/i.exec(getSystemContent(payload));
    return m ? m[1].trim() : '';
}

export function extractExample(payload) {
    const m = /<Example[^<>\n]*?>([\s\S]*?)<\/Example[^<>\n]*?>/i.exec(getSystemContent(payload));
    return m ? m[1].trim() : '';
}

/** The first assistant message (the chat's opening greeting). */
export function extractFirstMessage(payload) {
    const msgs = payload?.messages;
    if (!Array.isArray(msgs)) return '';
    for (const m of msgs) {
        if (m && m.role === 'assistant' && typeof m.content === 'string') return m.content.trim();
    }
    return '';
}

// Scripts written without spaces between words (and Korean, whose particles attach to the name):
// a word boundary means nothing there, so a name in them is matched as a plain substring.
const UNSPACED = String.raw`\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}`;
const UNSPACED_RE = new RegExp(`[${UNSPACED}]`, 'u');
// A character that continues a word in a spaced script (Latin, Cyrillic, Greek, ...).
const SPACED_WORD = String.raw`[[\p{L}\p{M}\p{N}_]--[${UNSPACED}]]`;

/**
 * A regex matching `name` only where it is not part of a longer word. Each edge of the name is
 * checked only when that edge is in a spaced script, and only against spaced-script letters, so
 * "Ann" leaves "Annual" alone but is found in "これはAnnです", and "佐藤美咲" is found in "佐藤美咲は".
 */
function wholeName(name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\/]/g, (m) => `\\${m}`);
    const chars = [...name];
    const left = UNSPACED_RE.test(chars[0]) ? '' : `(?<!${SPACED_WORD})`;
    const right = UNSPACED_RE.test(chars.at(-1)) ? '' : `(?!${SPACED_WORD})`;
    return new RegExp(`${left}${escaped}${right}`, 'gv');
}

// Long enough to put back: 3+ characters, or 2 when both are in a script without spaces
// (美咲, 민수), where two characters are a normal full name. A two-letter Latin name ("An", "Al")
// could be a common word, so it is left alone.
function restorableName(name) {
    const chars = [...name];
    if (chars.length >= 3) return true;
    return chars.length === 2 && chars.every(c => UNSPACED_RE.test(c));
}

/**
 * Puts {{char}} / {{user}} back; shorter names (see restorableName) are left alone. A name is
 * replaced only as a whole word, so "Ann" leaves "Annual" alone. The user name is cl-helper's
 * random sentinel, which occurs nowhere else, so it is replaced wherever it appears.
 */
export function restoreMacros(text, { charNames = [], userName = '' } = {}) {
    if (!text) return text || '';
    let out = String(text);
    const chars = [...new Set(charNames.map(n => String(n || '').trim()).filter(restorableName))]
        .sort((a, b) => [...b].length - [...a].length);
    for (const name of chars) out = out.replace(wholeName(name), '{{char}}');
    const user = String(userName || '').trim();
    if (user.length >= 3) out = out.split(user).join('{{user}}');
    return out;
}

const CREDIT_CORE = String.raw`created[ \t]+by[ \t]+[^\n]{1,120}?[ \t]+on[ \t]+(?:https?://)?(?:www\.)?janitor\.?ai(?:\.com)?\b/?`;
const CREDIT_DECOR = String.raw`[\[\]()*_~|>\-–—.! \t]*`;
const CREDIT_LINE = new RegExp(`^${CREDIT_DECOR}${CREDIT_CORE}${CREDIT_DECOR}(?:\\r?\\n|$)`, 'gim');
const CREDIT_INLINE = new RegExp(String.raw`[ \t]*[\[(*_~]*[ \t]*${CREDIT_CORE}[\])*_~]*[.!]?`, 'gi');

/** Removes JanitorAI's "created by {author} on janitorai.com" credit. */
export function stripJanitorCredit(text) {
    if (!text) return text || '';
    CREDIT_INLINE.lastIndex = 0;
    if (!CREDIT_INLINE.test(text)) return text;
    CREDIT_INLINE.lastIndex = 0;
    return tidy(String(text).replace(CREDIT_LINE, '').replace(CREDIT_INLINE, ''));
}

/**
 * Isolates the closed-lorebook text of one captured payload: the system message outside the
 * wrapper blocks, plus the latest user turn's injected lore, minus card lines and public entries.
 */
export function separate(payload, knownCard = '', publicContents = [], submitted = '') {
    const systemContent = getSystemContent(payload);
    const a = stripWrappers(systemContent);
    const b = subtractKnownCard(a.out, knownCard);
    const c = stripPublicEntries(b.out, publicContents);
    const systemLore = tidy(c.out);

    const userB = subtractKnownCard(userTurnLore(payload, submitted), knownCard);
    const userC = stripPublicEntries(userB.out, publicContents);
    const userLore = tidy(userC.out);

    const lorebookText = mergeLorebookTexts([systemLore, userLore]);
    const removed = [...a.removed];
    if (b.removed.length || userB.removed.length) removed.push({ label: 'knownCard', text: [...b.removed, ...userB.removed].join('\n') });
    if (c.removed.length || userC.removed.length) removed.push({ label: 'publicLorebook', text: [...c.removed, ...userC.removed].join('\n\n') });
    return { systemContent, lorebookText, removed, entries: splitEntries(lorebookText) };
}

// ---------------------------------------------------------------------------------- field diff
//
// Lore placed INTO the card's own fields (placement: personality/scenario/example_dialogs, or an
// advanced script) never reaches separate(): it drops those blocks whole. Recovered as a diff:
// every capture sends "." first (BEFORE) and then the trigger (AFTER); lines in AFTER but not in
// BEFORE were injected by what the trigger fired. A second pass diffs BEFORE against the public
// catalog fields, for always-on entries; it needs a public definition.

export const FIELDS = ['persona', 'scenario', 'example', 'firstMessage'];
const MIN_INJECTION_CHARS = 24;

const fold = (s) => String(s)
    .replace(/['‘’ʼ]/g, "'")
    .replace(/["“”]/g, '"')
    .replace(/[-–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** The four injectable fields of one payload, macros restored with `restore`. */
export function fieldsFromPayload(payload, restore = (s) => s) {
    return {
        persona: restore(extractCard(payload)),
        scenario: restore(extractScenario(payload)),
        example: restore(extractExample(payload)),
        firstMessage: restore(extractFirstMessage(payload)),
    };
}

/**
 * The clean catalog fields; only meaningful for a public definition. `restore` is the same macro
 * restore the captured fields went through, so a card that writes its name literally compares
 * line for line instead of every such line reading as injected lore.
 */
export function fieldsFromMeta(meta, restore = (s) => s) {
    if (!meta) return null;
    const str = (v) => restore((v ?? '').toString());
    const greetings = [str(meta.first_message), ...(Array.isArray(meta.first_messages) ? meta.first_messages.filter(g => typeof g === 'string') : [])]
        .filter(g => g.trim()).join('\n');
    return {
        persona: str(meta.personality),
        scenario: str(meta.scenario),
        example: str(meta.example_dialogs ?? meta.mes_example),
        firstMessage: greetings,
    };
}

// Text with a letter or digit in it; a run of punctuation ("***", "---") is formatting, not lore.
const HAS_WORDS = /[\p{L}\p{N}]/u;

function residue(after, before) {
    if (!String(after).trim()) return [];
    const known = new Set();
    for (const line of String(before).split('\n')) {
        const f = fold(line);
        if (f) known.add(f);
    }
    const blocks = [];
    let current = [];
    const flush = () => {
        const text = current.join('\n').trim();
        current = [];
        if (HAS_WORDS.test(text)) blocks.push(text);
    };
    for (const line of String(after).split('\n')) {
        const f = fold(line);
        if (f && known.has(f)) flush();
        else current.push(line);
    }
    flush();
    return blocks;
}

/**
 * Recovers lore injected into the capture's own fields. Returns [{ field, text, short? }]. A block
 * under MIN_INJECTION_CHARS is kept with `short: true` rather than dropped: it is as likely to be a
 * real entry ("Mira is a vampire.") as noise, and only the user can tell.
 * @param {Object} o
 * @param {Object} o.capture - fields of the trigger capture
 * @param {Object[]} [o.extraCaptures] - fields of split passes
 * @param {Object|null} [o.probe] - fields of the "." capture (BEFORE)
 * @param {Object|null} [o.clean] - public catalog fields
 * @param {string[]} [o.publicContents]
 * @param {string} [o.existing] - lore separate() already isolated
 */
export function scanInjectedFields({ capture, extraCaptures = [], probe = null, clean = null, publicContents = [], existing = '' }) {
    if (!probe && !clean) return [];
    const blocks = [];
    const seen = new Set();
    const alreadyIsolated = fold(existing);
    const collect = (field, after, before) => {
        for (const block of residue(after, before)) {
            const text = withoutPublicEntries(block, publicContents).trim();
            const f = fold(text);
            if (!HAS_WORDS.test(text)) continue;
            if (alreadyIsolated.includes(f)) continue;
            if (seen.has(f)) continue;
            seen.add(f);
            blocks.push(f.length < MIN_INJECTION_CHARS ? { field, text, short: true } : { field, text });
        }
    };
    for (const field of FIELDS) {
        const after = capture[field] || '';
        if (probe) {
            for (const pass of [capture, ...extraCaptures]) {
                if (String(pass[field] || '').trim()) collect(field, pass[field], probe[field] || '');
            }
        }
        if (!after.trim()) continue;
        // An empty clean field means the catalog withholds it, not that nothing was there.
        const baseline = clean?.[field] || '';
        if (baseline.trim()) collect(field, probe?.[field] ?? after, baseline);
    }
    return blocks;
}

/**
 * `text` with every line the scan recovered from `field` taken back out. Short blocks stay in: they
 * are uncertain, and a line wrongly left in the card costs less than one wrongly taken out.
 */
export function withoutInjected(text, field, blocks) {
    const injected = new Set();
    for (const b of blocks) {
        if (b.field !== field || b.short) continue;
        for (const line of b.text.split('\n')) {
            const f = fold(line);
            if (f) injected.add(f);
        }
    }
    if (!injected.size || !text) return text || '';
    return String(text).split('\n').filter(line => !injected.has(fold(line))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------------------------- lore budget
//
// JanitorAI stops injecting lore once one prompt holds about 120k tokens of it, silently. A
// capture at the cap may have lost entries, so the trigger is re-sent in smaller pieces.

export const LORE_TOKEN_CAP = 120000;
export const LORE_SATURATION_MARGIN = 8000;

let _encoder = null;
let _encoderTried = false;

/**
 * Token counter on cl100k_base, the vocabulary JanitorAI's client counts with. Uses the tiktoken
 * package SillyTavern ships; without it, a deliberately high estimate (an extra pass is cheap, a
 * lost entry is not).
 */
export async function loadLoreBudget() {
    if (!_encoderTried) {
        _encoderTried = true;
        try {
            const mod = await import('tiktoken');
            const tiktoken = mod.default || mod;
            _encoder = tiktoken.get_encoding('cl100k_base');
        } catch {
            _encoder = null;
        }
    }
    const enc = _encoder;
    const count = enc
        ? (t) => (t ? enc.encode(t, [], []).length : 0)
        : (t) => (t ? Math.ceil(t.length / 3) : 0);
    return makeLoreBudget(count, !!enc);
}

export function makeLoreBudget(count, exact = true) {
    const wrapperTokens = (blocks) => blocks.reduce((sum, b) => sum + count(b.text), 0);
    const loreTokens = (payload, { probe = null, submitted = '' } = {}) => {
        const split = stripWrappers(getSystemContent(payload));
        let lore = count(split.out.trim()) + count(userTurnLore(payload, submitted));
        if (probe) {
            const grown = wrapperTokens(split.removed) - wrapperTokens(stripWrappers(getSystemContent(probe)).removed);
            if (grown > 0) lore += grown;
        }
        return lore;
    };
    return {
        exact,
        count,
        loreTokens,
        isSaturated: (payload, opts) => loreTokens(payload, opts) >= LORE_TOKEN_CAP - LORE_SATURATION_MARGIN,
    };
}

const TRIGGER_BOUNDARIES = [
    [/\n\s*\n/, '\n\n'],
    [/\n/, '\n'],
    [/(?<=[.!?…])\s+/, ' '],
    [/\s+/, ' '],
];

/** Halves a trigger at the coarsest boundary with more than one piece; [text] when it can't. */
export function splitTrigger(text) {
    const trimmed = String(text || '').trim();
    for (const [boundary, joiner] of TRIGGER_BOUNDARIES) {
        const units = trimmed.split(boundary).map(u => u.trim()).filter(Boolean);
        if (units.length < 2) continue;
        const total = units.reduce((s, u) => s + u.length, 0);
        let cut = 1;
        let left = units[0].length;
        while (cut < units.length - 1 && (left + units[cut].length) * 2 <= total + units[cut].length) {
            left += units[cut].length;
            cut++;
        }
        return [units.slice(0, cut).join(joiner), units.slice(cut).join(joiner)];
    }
    return [trimmed];
}

// ---------------------------------------------------------------------------------- greetings

/** Blanks and repeats dropped, author order kept; the first survivor is the opening line. */
export function normalizeGreetings(primary, others = []) {
    const ordered = [];
    const seen = new Set();
    for (const candidate of [primary, ...others]) {
        const g = String(candidate ?? '').trim();
        if (!g || seen.has(g)) continue;
        seen.add(g);
        ordered.push(g);
    }
    return { firstMes: ordered[0] || '', alternates: ordered.slice(1) };
}

/**
 * Greetings for an extracted card: the chat object first (it carries them even for a closed
 * card), then the catalog; the captured assistant turn only when neither had one.
 */
export function normalizeExtractedGreetings({ chat = [], catalog = [], captured = '' } = {}) {
    const sources = [...chat, ...catalog];
    const hasGreeting = sources.some(g => String(g ?? '').trim());
    return normalizeGreetings(sources.length ? sources[0] : null, [...sources.slice(1), ...(hasGreeting ? [] : [captured])]);
}

// ---------------------------------------------------------------------------------- catalog context

export function htmlToText(html) {
    return String(html || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h\d)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

/** Name, tags, description, scenario and lorebook titles: dense with names, cheap to send. */
export function buildCatalogContext(meta) {
    if (!meta) return '';
    const parts = [];
    if (meta.name) parts.push(`Name: ${meta.name}`);
    const tags = (Array.isArray(meta.custom_tags) ? meta.custom_tags : []).map(t => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean);
    if (tags.length) parts.push(`Tags: ${tags.join(', ')}`);
    const desc = htmlToText(meta.description);
    if (desc) parts.push(`Catalog description:\n${desc}`);
    const scenario = htmlToText(meta.scenario);
    if (scenario) parts.push(`Scenario:\n${scenario}`);
    const books = (Array.isArray(meta.scripts) ? meta.scripts : [])
        .filter(s => s && (s.type === 'lorebook' || s.type === 'advanced'))
        .map(s => `- ${s.title || ''}${s.description ? `: ${s.description}` : ''}`);
    if (books.length) parts.push(`Attached lorebooks (titles only — contents are hidden):\n${books.join('\n')}`);
    return parts.join('\n\n');
}

/** The greetings the catalog carries, normalised and joined. */
export function catalogGreetings(meta) {
    const g = normalizeGreetings(typeof meta?.first_message === 'string' ? meta.first_message : null,
        Array.isArray(meta?.first_messages) ? meta.first_messages.filter(x => typeof x === 'string') : []);
    return [g.firstMes, ...g.alternates].filter(Boolean).join('\n\n---\n\n');
}

export function definitionPublic(meta) {
    if (meta?.showdefinition !== true) return false;
    return !!(String(meta.personality || '').trim() || String(meta.scenario || '').trim());
}

export function allowsProxy(meta) {
    return !meta || meta.allow_proxy !== false;
}

/** Parses a /hampter/script record: JSON entries, or JS source for an advanced script. */
export function parseScriptRecord(rec) {
    const raw = rec?.script;
    let entries = [];
    if (Array.isArray(raw)) entries = raw;
    else if (typeof raw === 'string' && raw.trim()) {
        try { const a = JSON.parse(raw); if (Array.isArray(a)) entries = a; } catch { /* JS */ }
    }
    const usable = entries.filter(e => e && typeof e === 'object' && String(e.content ?? '').trim());
    let jsSource = '';
    if (!usable.length && typeof raw === 'string' && raw.trim()) {
        try { if (!Array.isArray(JSON.parse(raw))) jsSource = raw.trim(); } catch { jsSource = raw.trim(); }
    }
    return { entries: usable, jsSource };
}

/** The lorebook description lives in the /scripts/<id> page's embedded store, double-encoded. */
export function parsePublishedContent(html) {
    const re = /JSON\.parse\("((?:[^"\\]|\\.)*)"\)/g;
    let m;
    while ((m = re.exec(String(html || '')))) {
        let obj;
        try { obj = JSON.parse(JSON.parse(`"${m[1]}"`)); } catch { continue; }
        if (!obj || typeof obj !== 'object') continue;
        for (const v of Object.values(obj)) {
            if (!v || typeof v !== 'object') continue;
            const c = v.scriptPublishedContent?.content;
            if (typeof c === 'string' && c.trim()) return c;
            const d = v.script?.description;
            if (typeof d === 'string' && d.trim()) return d;
        }
    }
    return '';
}
