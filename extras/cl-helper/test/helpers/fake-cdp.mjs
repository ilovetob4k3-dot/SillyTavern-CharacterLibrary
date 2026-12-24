// A stand-in Chrome DevTools endpoint with a scripted janitorai.com behind it, so cl-helper's
// JanitorAI routes run end to end: real CdpClient, real websocket, real route code.
//
// The site answers the in-page fetches cl-helper evaluates (janitoraiCall and the DELETE
// snippets), the chat composer checks, and a message send, which it answers the way JanitorAI's
// proxy mode does: a generateAlpha response carrying the assembled prompt.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(text) {
    const payload = Buffer.from(text, 'utf8');
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x81, len]);
    else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    return Buffer.concat([head, payload]);
}

/** A JWT-shaped token (unsigned) with these claims. */
export function fakeJwt(claims) {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}.sig`;
}

/** The supabase session cookie janitorai.com keeps, for `token`. */
export function sessionCookie(token, refresh = 'refresh-1') {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const value = 'base64-' + Buffer.from(JSON.stringify({ access_token: token, refresh_token: refresh, user: { id: claims.sub } })).toString('base64');
    return { name: 'sb-mcmzxtzommpnxkynddbo-auth-token', value, domain: 'janitorai.com', path: '/' };
}

/** The account side of janitorai.com: settings, presets, personas, chats, profile. */
export function fakeJanitor({ detail, promptFor = () => null } = {}) {
    const site = {
        detail,
        promptFor,
        cookies: [],
        loginForm: false,
        // what each in-page call did, in order: "METHOD /path"
        log: [],
        settings: { source: 'openai', selected_proxy_config_id: 'user-preset', generation_settings: { context_length: 8000, temperature: 0.8 } },
        presets: [{ id: 'user-preset', name: 'My preset' }],
        profile: { name: 'Reader', profile: 'tall' },
        personas: new Map(),
        chats: new Map(),
        nextId: 1,
        // (method, path, body) => true to fail that call with HTTP 500
        fail: () => false,
        // (method, path, body) => true to kill the browser connection at that call
        die: () => false,
        // called before each call is answered; may be async
        before: null,
        sent: [],
    };
    site.handle = (method, path, body) => {
        const p = path.split('?')[0];
        if (p.startsWith('/hampter/characters/')) return { status: 200, data: site.detail };
        if (p === '/hampter/api-settings' && method === 'GET') {
            return { status: 200, data: { materialized: true, settings: { ...site.settings }, proxy_configs: site.presets.map(x => ({ ...x })) } };
        }
        if (p === '/hampter/api-settings' && method === 'PATCH') {
            for (const [k, v] of Object.entries(body || {})) site.settings[k] = v;
            return { status: 200, data: { ok: true } };
        }
        if (p === '/hampter/api-settings/proxy-configs' && method === 'POST') {
            site.presets.push({ id: `preset-${site.nextId++}`, name: body.name });
            return { status: 200, data: { proxy_configs: site.presets.map(x => ({ ...x })) } };
        }
        if (p.startsWith('/hampter/api-settings/proxy-configs/') && method === 'DELETE') {
            const id = p.split('/').pop();
            const i = site.presets.findIndex(x => x.id === id);
            if (i < 0) return { status: 404, data: null };
            site.presets.splice(i, 1);
            return { status: 204, data: null };
        }
        if (p === '/hampter/profiles/mine' && method === 'GET') return { status: 200, data: { ...site.profile } };
        if (p === '/hampter/profiles/mine' && method === 'PATCH') { Object.assign(site.profile, body); return { status: 200, data: { ...site.profile } }; }
        if (p === '/hampter/personas' && method === 'GET') return { status: 200, data: [...site.personas].map(([id, name]) => ({ id, name })) };
        if (p === '/hampter/personas' && method === 'POST') { const id = `persona-${site.nextId++}`; site.personas.set(id, body.name); return { status: 200, data: { id } }; }
        if (p.startsWith('/hampter/personas/') && method === 'DELETE') return { status: site.personas.delete(p.split('/').pop()) ? 204 : 404, data: null };
        if (p === '/hampter/chats' && method === 'POST') { const id = site.nextId++; site.chats.set(String(id), body); return { status: 200, data: { id } }; }
        if (p.startsWith('/hampter/chats/') && method === 'GET') return { status: 200, data: { character: { first_message: 'Hello there.' } } };
        if (p.startsWith('/hampter/chats/') && method === 'DELETE') return { status: site.chats.delete(p.split('/').pop()) ? 204 : 404, data: null };
        if (p.startsWith('/hampter/script/')) return { status: 404, data: null };
        return { status: 404, data: null };
    };
    return site;
}

/**
 * Starts the fake DevTools endpoint for `site`. Returns { endpoint, close, connections() }.
 */
export async function startFakeBrowser(site) {
    let port = 0;
    let connections = 0;
    const sockets = new Set();
    const server = createServer((req, res) => {
        if (req.url === '/json/version') {
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ Browser: 'FakeChrome/1.0', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake` }));
        }
        res.statusCode = 404; res.end();
    });
    server.on('upgrade', (req, socket) => {
        connections++;
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => {});
        const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + WS_MAGIC).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        serveConnection(socket, site);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    return {
        endpoint: `http://127.0.0.1:${port}`,
        connections: () => connections,
        close: () => new Promise(r => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
    };
}

function serveConnection(socket, site) {
    let buf = Buffer.alloc(0);
    let nextTarget = 1;
    let nextRequest = 1;
    const bodies = new Map();
    let dead = false;
    const send = (msg) => { if (!dead) { try { socket.write(frame(JSON.stringify(msg))); } catch {} } };
    const kill = () => { dead = true; socket.destroy(); };

    const pageCall = async (method, path, body) => {
        site.log.push(`${method} ${path}`);
        if (site.die(method, path, body)) { kill(); return new Promise(() => {}); }
        if (site.before) await site.before(method, path, body);
        if (site.fail(method, path, body)) return { status: 500, data: { error: 'boom' } };
        return site.handle(method, path, body);
    };

    const evaluate = async (expr, sessionId) => {
        let m = /const r = await fetch\(("(?:[^"\\]|\\.)*"), (\{[\s\S]*?\})\);\s*const t = await r\.text\(\);/.exec(expr);
        if (m) {
            const path = JSON.parse(m[1]);
            const init = JSON.parse(m[2]);
            const r = await pageCall(init.method || 'GET', path, init.body ? JSON.parse(init.body) : null);
            return { status: r.status, data: r.data, text: r.data ? null : '' };
        }
        m = /fetch\('(\/hampter\/[^']+)', \{\s*method: 'DELETE'/.exec(expr);
        if (m) return (await pageCall('DELETE', m[1], null)).status;
        if (/fetch\('\/scripts\//.test(expr)) return '';
        if (expr.includes("setAttribute('data-cl-composer'")) {
            const text = JSON.parse(/setter\.call\(ta, ("(?:[^"\\]|\\.)*")\);/.exec(expr)[1]);
            site.sent.push(text);
            if (site.die('SEND', text)) { kill(); return new Promise(() => {}); }
            const body = await site.promptFor(text);
            if (typeof body === 'string') {
                const requestId = `req-${nextRequest++}`;
                bodies.set(requestId, body);
                setTimeout(() => {
                    send({ method: 'Network.responseReceived', sessionId, params: { requestId, type: 'Fetch', response: { url: 'https://janitorai.com/generateAlpha' } } });
                    send({ method: 'Network.loadingFinished', sessionId, params: { requestId } });
                }, 5);
            }
            return { ok: true, clicked: true, placeholder: 'Type a message', label: 'Send' };
        }
        if (expr.includes('textarea[data-cl-composer]') && expr.includes('!t.value.trim()')) return true;
        if (expr.includes('.ta)()')) return true;
        if (expr.trim() === 'document.title') return 'JanitorAI';
        if (expr.includes('input[type="email"]')) return site.loginForm;
        if (/sign in\|log in\|login/.test(expr)) { if (site.onLoginClick) site.onLoginClick(); return true; }
        return null;
    };

    const handle = async (msg) => {
        const { id, method, params = {}, sessionId } = msg;
        const reply = (result) => send({ id, result, ...(sessionId ? { sessionId } : {}) });
        switch (method) {
            case 'Target.createTarget': return reply({ targetId: `T${nextTarget++}` });
            case 'Target.attachToTarget': return reply({ sessionId: `S-${params.targetId}` });
            case 'Target.closeTarget': return reply({ success: true });
            case 'Browser.close': return reply({});
            case 'Page.navigate':
                reply({ frameId: 'F' });
                setTimeout(() => send({ method: 'Page.loadEventFired', sessionId, params: {} }), 2);
                return;
            case 'Runtime.evaluate': {
                try {
                    const value = await evaluate(String(params.expression || ''), sessionId);
                    return reply({ result: { type: typeof value, value } });
                } catch (e) {
                    return reply({ result: { type: 'undefined' }, exceptionDetails: { text: e.message } });
                }
            }
            case 'Network.getCookies': return reply({ cookies: site.cookies.map(c => ({ ...c })) });
            case 'Network.setCookie': {
                site.cookies = site.cookies.filter(c => c.name !== params.name);
                site.cookies.push({ name: params.name, value: params.value, domain: params.domain, path: params.path });
                return reply({ success: true });
            }
            case 'Network.deleteCookies': site.cookies = site.cookies.filter(c => c.name !== params.name); return reply({});
            case 'Network.getResponseBody': return reply({ body: bodies.get(params.requestId) ?? '', base64Encoded: false });
            default: return reply({});
        }
    };

    socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
            if (buf.length < 2) return;
            const opcode = buf[0] & 0x0f;
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
            const masked = (buf[1] & 0x80) !== 0;
            const maskAt = off;
            if (masked) off += 4;
            if (buf.length < off + len) return;
            let payload = Buffer.from(buf.subarray(off, off + len));
            if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[maskAt + (i & 3)];
            buf = buf.subarray(off + len);
            if (opcode === 0x8) { kill(); return; }
            if (opcode === 0x9) continue;
            if (opcode === 0x1) {
                let msg;
                try { msg = JSON.parse(payload.toString('utf8')); } catch { continue; }
                handle(msg);
            }
        }
    });
}
