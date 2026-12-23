// Lets cl-helper use the Jiuguan Android app's own browser engine instead of launching Chrome.
//
// The app (a fork of Mtaisha/silly-tavern-apk with the CL bridge added) keeps hidden WebViews
// next to the SillyTavern page and answers a small control server on 127.0.0.1. It writes where
// that server is, its token and the app's process id to the file named by JIUGUAN_WEBVIEW_CONTROL.
//
// Android exposes every debuggable WebView over the DevTools protocol on the abstract unix socket
// `webview_devtools_remote_<pid>`, and only lets processes of the same app (or adb) connect. This
// Node process is a child of the app, so it qualifies. Those sockets speak the same protocol
// cl-helper already uses with Chrome, one websocket per page. What a WebView cannot do is open a
// new tab, so `Target.createTarget` is answered by asking the app for a new hidden WebView, and the
// browser-level session multiplexing cl-helper expects is rebuilt here on top of per-page sockets.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const JIUGUAN_ENDPOINT = 'jiuguan:webview';

const COMMAND_TIMEOUT = 30000;
const CREATE_TIMEOUT = 15000;
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms); }),
    ]).finally(() => clearTimeout(timer));
}

function controlFile() {
    return process.env.JIUGUAN_WEBVIEW_CONTROL || '';
}

function readControl() {
    const file = controlFile();
    if (!file) throw new Error('Not running inside the Jiuguan app with the CL bridge.');
    let info;
    try {
        info = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        throw new Error('The app\'s browser bridge is not up. Open the app (the SillyTavern screen) and try again.');
    }
    if (!info?.port || !info?.token || !info?.pid) throw new Error('The app\'s browser bridge file is incomplete.');
    return info;
}

/**
 * True when this server runs inside the app build that carries the bridge. Checked by the
 * environment alone: if the bridge file is missing (the app screen is closed), the right answer
 * is "open the app", not a hunt for a desktop Chrome that a phone does not have.
 */
export function jiuguanAvailable() {
    return !!controlFile();
}

async function control(path, body = {}) {
    const info = readControl();
    let resp;
    try {
        resp = await withTimeout(fetch(`http://127.0.0.1:${info.port}${path}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }), CREATE_TIMEOUT, `app ${path}`);
    } catch (e) {
        throw new Error(`The app's browser bridge did not answer (${e.message}). Open the app and try again.`);
    }
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data?.ok) throw new Error(data?.error || `The app's browser bridge answered HTTP ${resp.status}`);
    return data;
}

function devtoolsSocketPath() {
    return `\0webview_devtools_remote_${readControl().pid}`;
}

function devtoolsJson(path) {
    return withTimeout(new Promise((resolve, reject) => {
        const req = httpRequest({ socketPath: devtoolsSocketPath(), path, headers: { Host: 'localhost' } }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
                catch { reject(new Error(`DevTools answered ${path} with something that is not JSON`)); }
            });
        });
        req.on('error', (e) => reject(new Error(`Could not reach the app's WebView debugging socket: ${e.message}. Is the CL browser switch on in the app's settings?`)));
        req.end();
    }), CREATE_TIMEOUT, `DevTools ${path}`);
}

/** Minimal RFC 6455 client over a unix socket, because the built-in WebSocket only dials TCP. */
class UnixWebSocket {
    constructor(socketPath, path) {
        this._handlers = { message: new Set(), close: new Set() };
        this._buf = Buffer.alloc(0);
        this._fragments = [];
        this._open = false;
        this._closed = false;
        this.ready = new Promise((resolve, reject) => {
            const key = randomBytes(16).toString('base64');
            const expectAccept = createHash('sha1').update(key + WS_MAGIC).digest('base64');
            const sock = netConnect({ path: socketPath });
            this._sock = sock;
            let handshake = Buffer.alloc(0);
            const onData = (chunk) => {
                if (this._open) return this._onData(chunk);
                handshake = Buffer.concat([handshake, chunk]);
                const end = handshake.indexOf('\r\n\r\n');
                if (end < 0) return;
                const head = handshake.subarray(0, end).toString('latin1');
                const rest = handshake.subarray(end + 4);
                const status = head.split('\r\n')[0];
                const accept = (head.match(/^sec-websocket-accept:\s*(.+)$/im) || [])[1]?.trim();
                if (!/^HTTP\/1\.1 101/.test(status) || accept !== expectAccept) {
                    sock.destroy();
                    return reject(new Error(`DevTools refused the page socket (${status})`));
                }
                this._open = true;
                resolve();
                if (rest.length) this._onData(rest);
            };
            sock.on('data', onData);
            sock.on('error', (e) => { if (!this._open) reject(e); this._finish(); });
            sock.on('close', () => { if (!this._open) reject(new Error('DevTools closed the page socket')); this._finish(); });
            sock.on('connect', () => {
                sock.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
                    `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
            });
        });
    }

    on(event, fn) { this._handlers[event].add(fn); }

    _finish() {
        if (this._closed) return;
        this._closed = true;
        for (const fn of this._handlers.close) { try { fn(); } catch {} }
    }

    _onData(chunk) {
        this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
        for (;;) {
            const b = this._buf;
            if (b.length < 2) return;
            const fin = (b[0] & 0x80) !== 0;
            const opcode = b[0] & 0x0f;
            const masked = (b[1] & 0x80) !== 0;
            let len = b[1] & 0x7f;
            let off = 2;
            if (len === 126) {
                if (b.length < 4) return;
                len = b.readUInt16BE(2); off = 4;
            } else if (len === 127) {
                if (b.length < 10) return;
                len = Number(b.readBigUInt64BE(2)); off = 10;
            }
            const maskOff = off;
            if (masked) off += 4;
            if (b.length < off + len) return;
            let payload = b.subarray(off, off + len);
            if (masked) {
                const m = b.subarray(maskOff, maskOff + 4);
                payload = Buffer.from(payload.map((x, i) => x ^ m[i & 3]));
            }
            this._buf = b.subarray(off + len);
            this._frame(fin, opcode, payload);
        }
    }

    _frame(fin, opcode, payload) {
        if (opcode === 0x8) { this.close(); return; }
        if (opcode === 0x9) { this._write(0xA, payload); return; }
        if (opcode === 0xA) return;
        if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
            this._fragments.push(payload);
            if (!fin) return;
            const text = Buffer.concat(this._fragments).toString('utf8');
            this._fragments = [];
            for (const fn of this._handlers.message) { try { fn(text); } catch {} }
        }
    }

    _write(opcode, payload) {
        if (this._closed) throw new Error('Page socket closed');
        const len = payload.length;
        const head = [0x80 | opcode];
        if (len < 126) head.push(0x80 | len);
        else if (len < 65536) head.push(0x80 | 126, (len >> 8) & 0xff, len & 0xff);
        else {
            head.push(0x80 | 127);
            const big = Buffer.alloc(8); big.writeBigUInt64BE(BigInt(len));
            head.push(...big);
        }
        const mask = randomBytes(4);
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        this._sock.write(Buffer.concat([Buffer.from(head), mask, out]));
    }

    send(text) { this._write(0x1, Buffer.from(text, 'utf8')); }

    close() {
        if (this._closed) return;
        try { this._write(0x8, Buffer.alloc(0)); } catch {}
        try { this._sock.end(); } catch {}
        this._finish();
    }
}

let _resetDone = false;
// Shared by every connect that arrives while the first reset is in flight: a second /reset would
// close the view the first connection just made.
let _resetPending = null;

function resetOnce() {
    if (!_resetPending) {
        _resetPending = control('/reset')
            .then(() => { _resetDone = true; })
            .finally(() => { _resetPending = null; });
    }
    return _resetPending;
}

/**
 * Stands in for cl-helper's CdpClient: same send/on/waitFor/close surface, browser-level
 * commands emulated, page-level commands forwarded to the WebView the session belongs to.
 */
export class JiuguanCdpClient {
    constructor(info) {
        this.info = info;
        this._listeners = new Set();
        this._closed = false;
        this._targets = new Map();   // targetId -> { appId, wsPath }
        this._sessions = new Map();  // sessionId -> { ws, targetId, pending, nextId }
    }

    static async connect() {
        // Hidden WebViews left by an earlier server run would sit there forever; clear them once.
        if (!_resetDone) {
            await resetOnce();
        } else {
            await control('/ping');
        }
        // Some WebView builds answer only /json/list; the version is cosmetic, so don't insist on it.
        const version = await devtoolsJson('/json/version').catch(() => devtoolsJson('/json/list').then(() => ({})));
        const browser = String(version?.Browser || 'Android WebView');
        return new JiuguanCdpClient({ ...version, Browser: `${browser} (this phone)` });
    }

    on(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

    _emit(msg) { for (const fn of this._listeners) { try { fn(msg); } catch {} } }

    waitFor(method, sessionId, ms) {
        let off;
        return withTimeout(new Promise((resolve) => {
            off = this.on((msg) => {
                if (msg.method !== method) return;
                if (sessionId && msg.sessionId !== sessionId) return;
                resolve(msg.params);
            });
        }), ms, method).finally(() => off?.());
    }

    async send(method, params = {}, sessionId) {
        if (this._closed) throw new Error('Browser connection closed');
        if (sessionId) return this._sendToPage(sessionId, method, params);
        switch (method) {
            case 'Target.createTarget': return this._createTarget(params);
            case 'Target.attachToTarget': return this._attach(params.targetId);
            case 'Target.closeTarget': return this._closeTarget(params.targetId);
            case 'Browser.close': await this._closeAll(); return {};
            default: throw new Error(`${method} is not available in the app's browser`);
        }
    }

    async _createTarget({ url }) {
        const { id, marker } = await control('/create');
        const deadline = Date.now() + CREATE_TIMEOUT;
        let found = null;
        while (!found && Date.now() < deadline) {
            const list = await devtoolsJson('/json/list').catch(() => []);
            // The app puts the marker in both the address and the title of a new view.
            found = (Array.isArray(list) ? list : [])
                .find(t => String(t.url || '').includes(marker) || String(t.title || '') === marker);
            if (!found) await new Promise(r => setTimeout(r, 250));
        }
        if (!found) {
            await control('/close', { id }).catch(() => {});
            throw new Error('The app made a browser view, but it never showed up for debugging.');
        }
        // Over a unix socket the advertised address may have no host (ws:///devtools/page/...),
        // which URL parsing would misread, so take the path out directly.
        const wsPath = (String(found.webSocketDebuggerUrl || '').match(/\/devtools\/page\/[^?#\s]+/) || [])[0]
            || `/devtools/page/${found.id}`;
        this._targets.set(found.id, { appId: id, wsPath });
        if (url && url !== 'about:blank') {
            const { sessionId } = await this._attach(found.id);
            await this._sendToPage(sessionId, 'Page.navigate', { url });
        }
        return { targetId: found.id };
    }

    async _attach(targetId) {
        const target = this._targets.get(targetId);
        if (!target) throw new Error('No such target');
        const ws = new UnixWebSocket(devtoolsSocketPath(), target.wsPath);
        await withTimeout(ws.ready, CREATE_TIMEOUT, 'page socket');
        const sessionId = `jg-${randomUUID()}`;
        const session = { ws, targetId, pending: new Map(), nextId: 0 };
        this._sessions.set(sessionId, session);
        ws.on('message', (text) => {
            let msg;
            try { msg = JSON.parse(text); } catch { return; }
            if (msg.id && session.pending.has(msg.id)) {
                const p = session.pending.get(msg.id);
                session.pending.delete(msg.id);
                if (msg.error) p.reject(new Error(msg.error.message || 'Browser command failed'));
                else p.resolve(msg.result);
                return;
            }
            if (msg.method) this._emit({ ...msg, sessionId });
        });
        ws.on('close', () => {
            for (const p of session.pending.values()) p.reject(new Error('Browser view closed'));
            session.pending.clear();
            this._sessions.delete(sessionId);
        });
        return { sessionId };
    }

    _sendToPage(sessionId, method, params) {
        // A WebView has no tabs to raise; it is already rendering behind the SillyTavern page.
        if (method === 'Page.bringToFront') return Promise.resolve({});
        const session = this._sessions.get(sessionId);
        if (!session) return Promise.reject(new Error('Browser view closed'));
        const id = ++session.nextId;
        const p = new Promise((resolve, reject) => session.pending.set(id, { resolve, reject }));
        try {
            session.ws.send(JSON.stringify({ id, method, params }));
        } catch (e) {
            session.pending.delete(id);
            return Promise.reject(e);
        }
        return withTimeout(p, COMMAND_TIMEOUT, method).finally(() => session.pending.delete(id));
    }

    async _closeTarget(targetId) {
        for (const [sid, s] of this._sessions) {
            if (s.targetId === targetId) { s.ws.close(); this._sessions.delete(sid); }
        }
        const target = this._targets.get(targetId);
        this._targets.delete(targetId);
        if (target) await control('/close', { id: target.appId }).catch(() => {});
        return { success: true };
    }

    async _closeAll() {
        for (const targetId of [...this._targets.keys()]) await this._closeTarget(targetId);
    }

    close() {
        if (this._closed) return;
        this._closed = true;
        // cl-helper closes its pages before the client; anything still open was abandoned.
        this._closeAll().catch(() => {});
    }
}

/** Closes every hidden view the app holds, for the "Stop" button. */
export async function jiuguanReset() {
    await control('/reset');
}
