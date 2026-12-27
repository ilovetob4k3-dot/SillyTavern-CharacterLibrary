// CharacterTavern's and JannyAI's setup once stopped with an error (two flags it uses had lost their
// declarations), before it wired the sign-in box and the card preview. Every button there was dead
// and nothing said so. Start each source as the page does and tap the buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installImportEnv } from './helpers/import-env.mjs';

const env = await installImportEnv({});
const { CoreAPI, dom } = env;
// a browser window listens for events; this node one is given the two calls the views use
window.addEventListener ||= () => {};
window.removeEventListener ||= () => {};
window.postMessage ||= () => {};
window.location ||= { origin: 'http://127.0.0.1:8000', href: 'http://127.0.0.1:8000/', protocol: 'http:', host: '127.0.0.1:8000' };

async function start(dir, name) {
    const provider = (await import(`../modules/providers/${dir}/${name}-provider.js`)).default;
    const view = (await import(`../modules/providers/${dir}/${name}-browse.js`)).default;
    await env.initProvider(provider);
    view.provider = provider;
    CoreAPI.getProvider = () => provider;
    await view.activate(dom.el('onlineView'), { domRecreated: true });
    return view;
}

test('CharacterTavern: Settings’ Sign in asks the app for its window', async () => {
    const asked = [];
    window.TavernDroidNative = { openSiteBrowser(site) { asked.push(site); return true; } };
    try {
        await start('chartavern', 'chartavern');
        void window.ctSignInThroughApp(); // waits for the window to close; only the ask matters here
        await new Promise(r => setTimeout(r, 20));
        assert.deepEqual(asked, ['chartavern']);
    } finally {
        delete window.TavernDroidNative;
    }
});

test('inside the app, what used to pop up a sign-in box opens Settings at that source', async () => {
    const opened = [];
    window.TavernDroidNative = { openSiteBrowser() { return true; } };
    window.openSettingsToProvider = (id) => { opened.push(id); return true; };
    try {
        await window.openCtLoginModal();
        const { openChubTokenModal } = await import('../modules/providers/chub/chub-browse.js');
        openChubTokenModal();
        assert.deepEqual(opened, ['settingsCtSection', 'settingsChubSection']);
    } finally {
        delete window.TavernDroidNative;
        delete window.openSettingsToProvider;
    }
});

test('CharacterTavern: Connect with nothing pasted says so', async () => {
    dom.toasts.length = 0;
    dom.el('ctCookieInput').value = '';
    dom.el('ctSaveCookieBtn').click();
    assert.ok(dom.toasts.some(t => t.some(part => /paste your session cookie/i.test(part))), JSON.stringify(dom.toasts));
});

test('JannyAI: the card preview’s close button is wired', async () => {
    await start('janny', 'janny');
    const overlay = dom.el('jannyCharModal');
    overlay.classList.remove('hidden');
    dom.el('jannyCharClose').click();
    assert.equal(overlay.classList.contains('hidden'), true);
});
