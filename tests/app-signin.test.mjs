// Signing in on a site's own page, in the CL phone app's sign-in window: CL opens the window, the
// app says when it closes, and cl-helper reads back what the site left in the app's browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appSigninAvailable, openAppSignin, readAppSignin, APP_SIGNIN_CLOSED_EVENT } from '../modules/providers/app-signin.js';

/** A window with the app's bridge; close(site) is the app telling the page the window closed. */
function fakeWindow({ bridge = true, opens = true } = {}) {
    const listeners = new Set();
    const opened = [];
    const win = {
        addEventListener(type, fn) { if (type === APP_SIGNIN_CLOSED_EVENT) listeners.add(fn); },
        removeEventListener(type, fn) { listeners.delete(fn); },
        close(site) { for (const fn of [...listeners]) fn({ detail: { site } }); },
        listeners,
        opened,
    };
    if (bridge) win.TavernDroidNative = { openSiteBrowser(site) { opened.push(site); return opens; } };
    return win;
}

test('only inside an app that has the sign-in window', () => {
    assert.equal(appSigninAvailable(fakeWindow()), true);
    assert.equal(appSigninAvailable(fakeWindow({ bridge: false })), false);
    assert.equal(appSigninAvailable({ TavernDroidNative: {} }), false, 'an older app build has the bridge but not the window');
    assert.equal(appSigninAvailable(undefined), false);
});

test('open waits for that site’s window to close, then lets go of the listener', async () => {
    const win = fakeWindow();
    let done = false;
    const p = openAppSignin('chartavern', win).then(v => { done = v; });
    assert.deepEqual(win.opened, ['chartavern']);
    win.close('chub');
    await Promise.resolve();
    assert.equal(done, false, 'another site’s window closing is not this one');
    win.close('chartavern');
    await p;
    assert.equal(done, true);
    assert.equal(win.listeners.size, 0);
});

test('inside SillyTavern’s page CL is an iframe: the close heard on the top page counts, once', async () => {
    const top = fakeWindow({ bridge: false });
    const frame = fakeWindow();
    frame.top = top;
    let answers = 0;
    const p = openAppSignin('chub', frame).then(v => { answers += v ? 1 : 0; });
    top.close('chub'); // the app told only the top page
    await Promise.race([p, new Promise(r => setTimeout(r, 50))]);
    assert.equal(answers, 1, 'heard through the top page');
    top.close('chub');
    frame.close('chub');
    await Promise.resolve();
    assert.equal(answers, 1, 'and only once');
    assert.equal(top.listeners.size + frame.listeners.size, 0, 'both listeners let go');
});

test('a bridge only on the top page is used from the frame', async () => {
    const top = fakeWindow();
    const frame = fakeWindow({ bridge: false });
    frame.top = top;
    assert.equal(appSigninAvailable(frame), true);
    const p = openAppSignin('chartavern', frame);
    assert.deepEqual(top.opened, ['chartavern']);
    top.close('chartavern');
    assert.equal(await p, true);
});

test('a window the app would not open answers false at once', async () => {
    const win = fakeWindow({ opens: false });
    assert.equal(await openAppSignin('chub', win), false);
    assert.equal(win.listeners.size, 0);
    assert.equal(await openAppSignin('chub', fakeWindow({ bridge: false })), false);
});

test('read asks cl-helper, and says to update an older one', async () => {
    const asked = [];
    const answer = (status, body) => async (url, method, body2) => {
        asked.push([url, method, body2]);
        return { status, ok: status < 400, json: async () => body };
    };
    assert.deepEqual(await readAppSignin(answer(200, { ok: true, value: 'v' }), 'chub'), { ok: true, value: 'v' });
    assert.deepEqual(asked[0], ['/plugins/cl-helper/app-signin-read', 'POST', { site: 'chub' }]);
    const old = await readAppSignin(answer(404, null), 'chub');
    assert.equal(old.ok, false);
    assert.match(old.error, /Update cl-helper/);
    const out = await readAppSignin(async () => { throw new Error('offline'); }, 'chub');
    assert.deepEqual(out, { ok: false, error: 'offline' });
});
