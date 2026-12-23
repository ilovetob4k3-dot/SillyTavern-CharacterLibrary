// Pulls named top-level function declarations out of a large browser script (app/library.js has no
// module boundary to import through) and runs them in a vm context with the globals a test gives.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/** Source of `function name(` / `async function name(` through its closing brace. */
export function functionSource(src, name) {
    const re = new RegExp(`^(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm');
    const m = re.exec(src);
    if (!m) throw new Error(`function ${name} not found`);
    let i = src.indexOf('{', src.indexOf(')', m.index));
    // Parameter defaults can hold braces (`opts = {}`): find the body's brace after the param list.
    const params = src.slice(m.index, i);
    if ((params.match(/\(/g) || []).length !== (params.match(/\)/g) || []).length) {
        let depth = 0;
        for (let j = src.indexOf('(', m.index); j < src.length; j++) {
            if (src[j] === '(') depth++;
            else if (src[j] === ')' && --depth === 0) { i = src.indexOf('{', j); break; }
        }
    }
    let depth = 0;
    for (let j = i; j < src.length; j++) {
        const c = src[j];
        if (c === '"' || c === "'" || c === '`') {
            for (j++; j < src.length && src[j] !== c; j++) if (src[j] === '\\') j++;
            continue;
        }
        if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); continue; }
        if (c === '/' && src[j + 1] === '*') { j = src.indexOf('*/', j) + 1; continue; }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return src.slice(m.index, j + 1);
    }
    throw new Error(`function ${name} has no end`);
}

/**
 * Evaluates the named functions (and `extra` source) from `file` in a fresh context holding
 * `globals`; returns the context, so tests call ctx.fnName(...) and read what the code set.
 */
export function loadFunctions(file, names, globals = {}, extra = '') {
    const src = readFileSync(file, 'utf8');
    const code = [extra, ...names.map(n => functionSource(src, n))].join('\n\n')
        + `\n;Object.assign(globalThis, { ${names.join(', ')} });`;
    const ctx = vm.createContext({ console, setTimeout, clearTimeout, Promise, JSON, Blob, URL, ...globals });
    vm.runInContext(code, ctx, { filename: String(file) });
    return ctx;
}
