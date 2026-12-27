// Packs plain data the way SvelteKit serves a page's data (devalue): one flat array where every
// object and array holds indexes into it. promise(id) marks a value that arrives later as a chunk.
export const promise = (id) => ({ __promise: id });

export function pack(root) {
    const out = [];
    const add = (v) => {
        if (v === undefined) return -1;
        const at = out.length;
        out.push(null);
        if (v && v.__promise !== undefined) out[at] = ['Promise', add(v.__promise)];
        else if (Array.isArray(v)) out[at] = v.map(add);
        else if (v && typeof v === 'object') out[at] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, add(x)]));
        else out[at] = v;
        return at;
    };
    add(root);
    return out;
}

const node = (n) => n === 'skip' ? { type: 'skip' } : n?.error ? { type: 'error', error: n.error } : { type: 'data', data: pack(n), uses: {} };

/** The body of a __data.json answer: the page's nodes on line one, then a line per chunk. */
export const dataJson = (nodes, chunks = {}) => [
    JSON.stringify({ type: 'data', nodes: nodes.map(node) }),
    ...Object.entries(chunks).map(([id, data]) => JSON.stringify({ type: 'chunk', id: Number(id), data: pack(data) })),
].join('\n') + '\n';
