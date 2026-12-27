// Drives cl-helper's real routes without SillyTavern: a router that records handlers, and a call()
// that runs one with a fake req/res and resolves with what the route answered.
import { mkdtempSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PLUGIN_DIR = fileURLToPath(new URL('../../', import.meta.url));

export function makeRouter() {
    const routes = {};
    const router = new Proxy({}, {
        get: (_, method) => (path, ...handlers) => { routes[`${String(method).toUpperCase()} ${path}`] = handlers.at(-1); },
    });
    return { routes, router };
}

export const ADMIN = { profile: { admin: true } };

/** Runs the route at `key` ("POST /path") and resolves with { status, body }. */
export function call(routes, key, { body = {}, query = {}, user = ADMIN, headers = {}, params = {}, url = '/' } = {}) {
    const handler = routes[key];
    if (!handler) throw new Error(`no route ${key}`);
    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            status(c) { this.statusCode = c; return this; },
            json(d) { resolve({ status: this.statusCode, body: d }); return this; },
            send(d) { resolve({ status: this.statusCode, body: d }); return this; },
            end(d) { resolve({ status: this.statusCode, body: d }); return this; },
            set() { return this; }, setHeader() {}, type() { return this; },
        };
        Promise.resolve(handler({ body, query, params, url, headers, user }, res)).catch(reject);
    });
}

/** A fresh temp dir. */
export function tempDir(prefix = 'cl-helper-test-') {
    return mkdtempSync(join(tmpdir(), prefix));
}

/** Copies the named plugin files (default: every top-level file) into `dest`. */
export function copyPlugin(dest, names = null) {
    mkdirSync(dest, { recursive: true });
    const all = readdirSync(PLUGIN_DIR, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name);
    for (const name of names || all) copyFileSync(join(PLUGIN_DIR, name), join(dest, name));
    return dest;
}

/** Imports a copy of index.js from `dir` and runs init on a fresh router. */
export async function loadPluginFrom(dir) {
    const mod = await import(pathToFileURL(join(dir, 'index.js')).href);
    const { routes, router } = makeRouter();
    await mod.init(router);
    return { mod, routes };
}
