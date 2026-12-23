// Headless Chrome for tests that need a real DOM (focus, layout, CSS, MutationObserver).
// Needs puppeteer-core and a Chrome; without them the tests skip and say why. Where they are looked for:
//   CL_PUPPETEER: a puppeteer-core folder or the node_modules that holds one (else this checkout's own
//   node_modules, else a node_modules or e2e/node_modules in a folder above it);
//   CHROME_PATH, else the usual Linux and macOS install paths.
// Pages are served from this checkout over 127.0.0.1, read-only; a test adds its own pages by path.

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json' };

function findPuppeteer() {
    const tries = [];
    const env = process.env.CL_PUPPETEER;
    if (env) tries.push(env, path.join(env, 'puppeteer-core'));
    tries.push(path.join(ROOT, 'node_modules', 'puppeteer-core'));
    for (let dir = path.dirname(ROOT); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        tries.push(path.join(dir, 'node_modules', 'puppeteer-core'), path.join(dir, 'e2e', 'node_modules', 'puppeteer-core'));
    }
    const found = tries.find(p => existsSync(path.join(p, 'package.json')) && path.basename(p) === 'puppeteer-core');
    return found ? createRequire(path.join(found, 'package.json'))(found) : null;
}

function findChrome() {
    return [
        process.env.CHROME_PATH,
        '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ].find(p => p && existsSync(p)) || null;
}

/** Why the browser tests cannot run here, or null when they can. */
export function chromeMissing() {
    if (!findChrome()) return 'no Chrome found (set CHROME_PATH)';
    try {
        if (!findPuppeteer()) return 'puppeteer-core not found (set CL_PUPPETEER)';
    } catch (err) {
        return `puppeteer-core failed to load: ${err.message}`;
    }
    return null;
}

/**
 * Starts Chrome and a server for this checkout. `pages` maps extra paths to HTML.
 * @returns {Promise<{ browser, url: (p: string) => string, close: () => Promise<void> }>}
 */
export async function startChrome(pages = {}) {
    const puppeteer = findPuppeteer();
    const server = http.createServer(async (req, res) => {
        const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (pages[url] !== undefined) {
            res.writeHead(200, { 'content-type': 'text/html' });
            return res.end(pages[url]);
        }
        const file = path.join(ROOT, url);
        if (!file.startsWith(ROOT + path.sep)) {
            res.writeHead(403);
            return res.end();
        }
        try {
            const body = await readFile(file);
            res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
            res.end(body);
        } catch {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const browser = await puppeteer.launch({ executablePath: findChrome(), headless: 'new', args: ['--no-sandbox'] });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        browser,
        url: (p) => base + p,
        close: async () => {
            await browser.close();
            await new Promise(resolve => server.close(resolve));
        },
    };
}

/** A new page that fails the test on any uncaught page error. */
export async function newPage(chrome, { width = 390, height = 800, mobile = false } = {}) {
    const page = await chrome.browser.newPage();
    await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile });
    page.errors = [];
    page.on('pageerror', (err) => page.errors.push(String(err)));
    return page;
}

export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
