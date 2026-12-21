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

const SECTION_RE = /^\[ ([^[\]\n]{1,60}?) \][ \t]*$/gm;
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
    const entries = sliceByMarkers(text, LORE_ENTRY_RE).map(e => ({ title: e.label, content: e.text.trim() })).filter(e => e.content);
    if (entries.length) return entries;
    // No "[Title]:" headers: keep the body as one untitled chunk rather than lose it.
    return text.trim() ? [{ title: '', content: text.trim() }] : [];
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
    const mainIdx = messages.findIndex(m => m?.role === 'system' && /^\[ [^[\]\n]{1,60} \][ \t]*$/m.test(text(m)));
    const out = { preamble: '', sections: [], lore: [], userTurns: [], assistantTurns: [], trailingSystem: [], model: String(payload?.model || '') };
    if (mainIdx >= 0) {
        const sys = text(messages[mainIdx]);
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
export function mergeSaucepanCaptures(parsedList) {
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
    return {
        preamble: first.preamble || '',
        sections,
        lore: mergeLoreChunks(parsedList.map(p => p.lore)),
        greeting: (first.assistantTurns || []).find(t => t && t.trim() && t.trim() !== '(captured)') || '',
    };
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
