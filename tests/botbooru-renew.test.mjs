// Botbooru's sign-in is a token that lasts about 90 days. With "Stay signed in", CL signs in again
// with the kept details when the token is within a week of running out, so it never does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jwtExpiresAt, renewBotbooruIfDue } from '../modules/providers/botbooru/botbooru-renew.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 26);
const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ sub: 'u', exp })).toString('base64url')}.s`;

test('the token’s end date, or null when it carries none', () => {
    assert.equal(jwtExpiresAt(jwt(NOW / 1000 + 5)), NOW + 5000);
    assert.equal(jwtExpiresAt('not-a-jwt'), null);
    assert.equal(jwtExpiresAt(`h.${Buffer.from('{"sub":1}').toString('base64url')}.s`), null);
    assert.equal(jwtExpiresAt(null), null);
});

function env(settings, answer = { status: 200, data: { access_token: 'new' } }) {
    const asked = [];
    const s = { botbooruUsername: 'me', botbooruPassword: 'pw', ...settings };
    return {
        asked, settings: s,
        getSetting: (k) => s[k],
        setSettings: (o) => Object.assign(s, o),
        apiRequest: async (url, method, body) => { asked.push([url, method, body]); return { ok: answer.status < 400, status: answer.status, json: async () => answer.data }; },
        now: () => NOW,
    };
}

test('a week from running out: signed in again, the new token kept', async () => {
    const e = env({ botbooruToken: jwt(NOW / 1000 + 6 * DAY / 1000) });
    assert.equal(await renewBotbooruIfDue(e), 'renewed');
    assert.deepEqual(e.asked, [['/plugins/cl-helper/botbooru-login', 'POST', { username: 'me', password: 'pw' }]]);
    assert.equal(e.settings.botbooruToken, 'new');
});

test('already run out: the same', async () => {
    const e = env({ botbooruToken: jwt(NOW / 1000 - DAY / 1000) });
    assert.equal(await renewBotbooruIfDue(e), 'renewed');
});

test('not due, signed out, no kept details, or Stay signed in off: nothing is sent', async () => {
    for (const [why, settings] of [
        ['not-due', { botbooruToken: jwt(NOW / 1000 + 30 * DAY / 1000) }],
        ['signed-out', { botbooruToken: null }],
        ['no-details', { botbooruToken: jwt(NOW / 1000), botbooruPassword: null }],
        ['off', { botbooruToken: jwt(NOW / 1000), botbooruRememberCredentials: false }],
        ['not-due', { botbooruToken: 'opaque-pasted-token' }],
    ]) {
        const e = env(settings);
        assert.equal(await renewBotbooruIfDue(e), why);
        assert.equal(e.asked.length, 0, why);
    }
});

test('a refused sign-in keeps the old token', async () => {
    const old = jwt(NOW / 1000);
    const e = env({ botbooruToken: old }, { status: 401, data: { detail: 'bad' } });
    assert.equal(await renewBotbooruIfDue(e), 'failed');
    assert.equal(e.settings.botbooruToken, old);
});
