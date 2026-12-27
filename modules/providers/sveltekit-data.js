// Unpacks a SvelteKit page's data (<page>/__data.json). Pure: text in, plain data out.
//
// The first line holds the page's nodes (its layouts, then the page itself); each later line is a
// "chunk", a value the page was still waiting for. Values are packed by the devalue library: one flat
// array in which every object and array holds indexes into it, and a few negative numbers stand for
// values JSON has no word for.

const SPECIAL = { '-1': undefined, '-2': undefined, '-3': NaN, '-4': Infinity, '-5': -Infinity, '-6': -0 };
const LATE = Symbol('late');

/** @param {any[]} packed @returns {any} */
export function unpack(packed) {
    if (!Array.isArray(packed)) return undefined;
    const done = new Map();
    const at = (i) => {
        if (typeof i !== 'number' || i < 0) return SPECIAL[i];
        if (done.has(i)) return done.get(i);
        const v = packed[i];
        const keep = (x) => { done.set(i, x); return x; };
        if (v === null || typeof v !== 'object') return keep(v);
        if (!Array.isArray(v)) {
            const o = keep({});
            for (const [k, n] of Object.entries(v)) if (k !== '__proto__') o[k] = at(n);
            return o;
        }
        if (typeof v[0] !== 'string') {
            const a = keep([]);
            for (const n of v) a.push(at(n));
            return a;
        }
        const [type, ...args] = v;
        switch (type) {
            case 'Date': return keep(new Date(args[0]));
            case 'Set': { const a = keep([]); for (const n of args) a.push(at(n)); return a; }
            case 'Promise': return keep({ [LATE]: at(args[0]) });
            case 'null': { const o = keep({}); for (let k = 0; k < args.length; k += 2) if (args[k] !== '__proto__') o[args[k]] = at(args[k + 1]); return o; }
            default: return keep(typeof args[0] === 'number' ? at(args[0]) : args[0]);
        }
    };
    return at(0);
}

/**
 * @param {string} text the body of a __data.json answer
 * @returns {{ nodes: Array<{data?: any, error?: {status: number, message: string}}|null>, late: (ref: any) => any }|null}
 *   null when it is not page data at all. `late(value)` gives a value that came in a chunk (undefined
 *   if it never came); any other value comes back as it is.
 */
export function parseSveltekitData(text) {
    const lines = [];
    for (const line of String(text ?? '').split('\n')) {
        if (!line.trim()) continue;
        try { lines.push(JSON.parse(line)); } catch { if (!lines.length) return null; }
    }
    const head = lines[0];
    if (head?.type !== 'data' || !Array.isArray(head.nodes)) return null;
    const chunks = new Map(lines.slice(1).filter(c => c?.type === 'chunk' && c.data).map(c => [c.id, unpack(c.data)]));
    return {
        nodes: head.nodes.map(n => n?.type === 'data' ? { data: unpack(n.data) } : n?.type === 'error' ? { error: n.error || {} } : null),
        late: (ref) => ref && typeof ref === 'object' && LATE in ref ? chunks.get(ref[LATE]) : ref,
    };
}
