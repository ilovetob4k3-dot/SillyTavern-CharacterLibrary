// Takes apart the prompt Saucepan sends to a custom (unvetted) provider.
//
// The companion arrives as one system message of labelled sections:
//   [ Instructions ]      the companion's advanced prompt
//   [ Writing Style ]     its response formatting
//   [ Roleplay Card ]     the definition
//   [ User Description ]  the chatter's persona (not part of the card)
//   [ Lore ]              lorebook chunks retrieved for this turn, each headed "[Title]:"
// preceded by the provider config's own prompt and followed by the chat. Lore is retrieved by
// meaning, so each request carries only the chunks that matched it; captures of several turns are
// merged here. Nothing is judged or dropped by content: every section is returned for the user.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// Only Saucepan's own section names split the prompt. A card is free to use "[ Personality ]"
// style headings of its own, and those must stay inside the card rather than cut it short.
const KNOWN_SECTIONS = [
    'instructions', 'writing style', 'roleplay card', 'user description', 'lore', 'scenario',
    'example dialogue', 'example dialogues', 'example messages', 'examples', 'dialogue examples',
    'example conversation', 'example conversations',
];
const SECTION_RE = new RegExp(`^\\[ (${KNOWN_SECTIONS.map(n => n.replace(/ /g, '[ \\t]+')).join('|')}) \\][ \\t]*$`, 'gim');
const EXAMPLE_LABELS = ['example dialogue', 'example dialogues', 'example messages', 'examples', 'dialogue examples', 'example conversation', 'example conversations'];
const LORE_ENTRY_RE = /^\[([^[\]\n]{1,160})\]:[ \t]*$/gm;
const LORE_PREAMBLE_RE = /^The Lore section contains retrieved reference entries[^\n]*$/gim;

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

function sliceByMarkers(text, re) {
    const marks = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) marks.push({ label: m[1].trim(), start: m.index, bodyStart: m.index + m[0].length });
    return marks.map((mk, i) => ({
        label: mk.label,
        text: text.slice(mk.bodyStart, i + 1 < marks.length ? marks[i + 1].start : text.length).replace(/^\n+/, '').trimEnd(),
    }));
}

/** Lore chunks of a [ Lore ] section body: [{ title, content }]. */
export function parseLoreSection(body) {
    const text = String(body || '');
    LORE_ENTRY_RE.lastIndex = 0;
    const first = LORE_ENTRY_RE.exec(text);
    // Text ahead of the first "[Title]:" header (or a body with none) is kept as one untitled
    // chunk rather than lost.
    const lead = (first ? text.slice(0, first.index) : text).replace(LORE_PREAMBLE_RE, '').trim();
    const entries = sliceByMarkers(text, LORE_ENTRY_RE).map(e => ({ title: e.label, content: e.text.trim() })).filter(e => e.content);
    return lead ? [{ title: '', content: lead }, ...entries] : entries;
}

/**
 * One captured request, taken apart.
 * @returns {{ preamble: string, sections: Array<{label: string, text: string}>, lore: Array<{title: string, content: string}>,
 *   userTurns: string[], assistantTurns: string[], trailingSystem: string[], model: string }}
 */
export function parseSaucepanPayload(payload) {
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    const text = (m) => (typeof m?.content === 'string' ? m.content
        : Array.isArray(m?.content) ? m.content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('') : '');
    const hasSection = (t) => { SECTION_RE.lastIndex = 0; return SECTION_RE.test(t); };
    const mainIdx = messages.findIndex(m => m?.role === 'system' && hasSection(text(m)));
    const out = {
        preamble: '', sections: [], lore: [], userTurns: [], assistantTurns: [], trailingSystem: [],
        turns: [], system: '', model: String(payload?.model || ''),
    };
    if (mainIdx >= 0) {
        const sys = text(messages[mainIdx]);
        out.system = sys;
        SECTION_RE.lastIndex = 0;
        const first = SECTION_RE.exec(sys);
        out.preamble = first ? sys.slice(0, first.index).trim() : '';
        for (const s of sliceByMarkers(sys, SECTION_RE)) {
            if (/^lore$/i.test(s.label)) {
                out.lore.push(...parseLoreSection(s.text));
                continue;
            }
            const cleaned = s.text.replace(LORE_PREAMBLE_RE, '').trim();
            out.sections.push({ label: s.label, text: cleaned });
        }
    }
    messages.forEach((m, i) => {
        if (i === mainIdx) return;
        const t = text(m);
        out.turns.push({ role: String(m?.role || ''), text: t });
        if (m?.role === 'user') out.userTurns.push(t);
        else if (m?.role === 'assistant') out.assistantTurns.push(t);
        else if (m?.role === 'system' && i > mainIdx) out.trailingSystem.push(t);
    });
    return out;
}

/** Joins lore chunks from several captures, each chunk once, in first-seen order. */
export function mergeLoreChunks(lists) {
    const seen = new Set();
    const out = [];
    for (const list of lists) {
        for (const e of list || []) {
            const key = `${norm(e.title)}\u0000${norm(e.content)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ title: e.title, content: e.content });
        }
    }
    return out;
}

/**
 * Merges parsed captures: every section label once (the first non-empty copy wins; later copies
 * that differ are kept as variants so nothing is hidden), lore deduplicated across them.
 */
export function mergeSaucepanCaptures(parsedList, opts = {}) {
    const sections = [];
    const byLabel = new Map();
    for (const p of parsedList) {
        for (const s of p.sections) {
            const key = s.label.toLowerCase();
            const prior = byLabel.get(key);
            if (!prior) {
                const entry = { label: s.label, text: s.text, variants: [] };
                byLabel.set(key, entry);
                sections.push(entry);
            } else if (!prior.text && s.text) {
                prior.text = s.text;
            } else if (s.text && norm(s.text) !== norm(prior.text) && !prior.variants.some(v => norm(v) === norm(s.text))) {
                prior.variants.push(s.text);
            }
        }
    }
    const first = parsedList[0] || {};
    const split = splitPriorTurns(first.turns || [], opts);
    return {
        preamble: first.preamble || '',
        sections,
        lore: mergeLoreChunks(parsedList.map(p => p.lore)),
        greeting: split.greeting,
        exampleDialogue: split.examples,
        // The first request exactly as it arrived, so anything the split missed is still there.
        raw: { system: first.system || '', turns: (first.turns || []).filter(t => t.text !== '(captured)') },
    };
}

/**
 * The messages Saucepan put ahead of our first send: the scenario's greeting (the last assistant
 * turn, when the chat was opened with a scenario) and, before it, any example dialogue that came
 * as user/assistant turns. Returned in ST's mes_example form.
 */
// Saucepan opens every chat with this user turn; it is not dialogue. Only this exact text: an
// example turn can be a bracketed action of its own ("[nods slowly]").
const CHAT_MARKER = '[Start a new Chat]';
// The chatter's response instructions ride on their message as "[ Response Instructions ]".
const ownText = (t) => String(t || '').split(/\n\s*\[ Response Instructions \][ \t]*\n/)[0].trim();

export function splitPriorTurns(turns, { sentContent = null, hasGreeting = true } = {}) {
    let end = -1;
    for (let i = turns.length - 1; i >= 0; i--) {
        if (turns[i].role === 'user' && (sentContent == null || ownText(turns[i].text) === String(sentContent).trim())) { end = i; break; }
    }
    if (end < 0) return { greeting: '', examples: '' };
    const prior = turns.slice(0, end)
        .filter(t => t.text && t.text.trim() && t.text.trim() !== '(captured)' && t.text.trim() !== CHAT_MARKER);
    let greeting = '';
    if (hasGreeting) {
        const gi = prior.map(t => t.role).lastIndexOf('assistant');
        if (gi >= 0 && gi === prior.length - 1) greeting = prior.splice(gi, 1)[0].text;
    }
    const blocks = [];
    let cur = [];
    let lastRole = '';
    for (const t of prior) {
        if (t.role === 'system') {
            if (cur.length) { blocks.push(cur); cur = []; }
            blocks.push([t.text.trim()]);
            lastRole = '';
            continue;
        }
        if (t.role === 'user' && lastRole === 'assistant' && cur.length) { blocks.push(cur); cur = []; }
        cur.push(`${t.role === 'user' ? '{{user}}' : '{{char}}'}: ${t.text.trim()}`);
        lastRole = t.role;
    }
    if (cur.length) blocks.push(cur);
    const examples = blocks.map(b => `<START>\n${b.join('\n')}`).join('\n');
    return { greeting, examples };
}

/** The example-dialogue section, whatever Saucepan calls it, or ''. */
export function exampleSectionText(merged) {
    return merged.sections.find(s => EXAMPLE_LABELS.includes(s.label.toLowerCase().replace(/\s+/g, ' ')))?.text || '';
}

/** The section whose label matches `names` (case-insensitive), or ''. */
export function sectionText(merged, ...names) {
    const wanted = names.map(n => n.toLowerCase());
    return merged.sections.find(s => wanted.includes(s.label.toLowerCase()))?.text || '';
}

/**
 * Follow-up messages that steer Saucepan's retrieval toward different parts of the lore: the
 * card in pieces (names, places and topics it mentions), then the user's own queries.
 */
export function buildRetrievalQueries(cardText, extra = [], max = 4, pieceChars = 1500) {
    const queries = [];
    const paragraphs = String(cardText || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    let buf = '';
    for (const p of paragraphs) {
        if (buf && (buf.length + p.length + 2) > pieceChars) { queries.push(buf); buf = ''; }
        buf = buf ? `${buf}\n\n${p}` : p.slice(0, pieceChars);
    }
    if (buf) queries.push(buf);
    const extras = extra.map(e => String(e || '').trim()).filter(Boolean);
    // The user's queries always go; the card fills what is left of the budget.
    const room = Math.max(0, max - extras.length);
    return [...queries.slice(0, room), ...extras];
}
