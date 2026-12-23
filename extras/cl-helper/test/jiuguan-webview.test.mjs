// The Jiuguan bridge against a fake app control server and a fake WebView DevTools socket.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/plugin-harness.mjs';

const calls = [];
let failResets = 0;
const control = createServer((req, res) => {
    calls.push(req.url);
    const done = () => {
        if (req.url === '/reset' && failResets > 0) { failResets--; res.statusCode = 500; return res.end('{"ok":false,"error":"boom"}'); }
        res.setHeader('Content-Type', 'application/json');
        res.end('{"ok":true}');
    };
    // A slow reset is what lets a second first-connect arrive while the first is still waiting.
    setTimeout(done, req.url === '/reset' ? 60 : 0);
});
await new Promise(r => control.listen(0, '127.0.0.1', r));
const pid = 3000000 + Math.floor(Math.random() * 100000);
const devtools = createServer((req, res) => { res.end(JSON.stringify({ Browser: 'Chrome/120 WebView' })); });
await new Promise(r => devtools.listen(`\0webview_devtools_remote_${pid}`, r));
const file = join(tempDir(), 'bridge.json');
writeFileSync(file, JSON.stringify({ port: control.address().port, token: 'tok', pid }));
process.env.JIUGUAN_WEBVIEW_CONTROL = file;
const { JiuguanCdpClient } = await import('../jiuguan-webview.js');
after(() => { control.closeAllConnections(); control.close(); devtools.closeAllConnections(); devtools.close(); });

test('two first connections share one reset instead of the second closing the first one\'s views (audit M8)', async () => {
    failResets = 1;
    // A reset that fails is not remembered as done: both waiters see the failure, the next one retries.
    const failed = await Promise.allSettled([JiuguanCdpClient.connect(), JiuguanCdpClient.connect()]);
    assert.deepEqual(failed.map(r => r.status), ['rejected', 'rejected']);
    assert.deepEqual(calls.filter(c => c === '/reset').length, 1);

    calls.length = 0;
    const clients = await Promise.all([JiuguanCdpClient.connect(), JiuguanCdpClient.connect(), JiuguanCdpClient.connect()]);
    assert.equal(clients.length, 3);
    assert.deepEqual(calls.filter(c => c === '/reset').length, 1);

    calls.length = 0;
    await JiuguanCdpClient.connect();
    assert.deepEqual(calls, ['/ping']);
});
