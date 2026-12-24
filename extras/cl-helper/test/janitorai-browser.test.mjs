// cl-helper's JanitorAI routes end to end against a fake DevTools endpoint and a scripted
// janitorai.com (helpers/fake-cdp.mjs). Covers audit C2 (login never hands back the browser's
// session), I2 (incomplete lore is flagged) and I3 (an interrupted capture is put back).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { call, copyPlugin, loadPluginFrom, tempDir } from './helpers/plugin-harness.mjs';
import { fakeJanitor, fakeJwt, sessionCookie, startFakeBrowser } from './helpers/fake-cdp.mjs';

process.env.CL_HELPER_PAUSE_SCALE = '0.002';
const DATA = tempDir('cl-helper-data-');
globalThis.DATA_ROOT = DATA;
const RECORD = join(DATA, '_cl-helper', 'janitorai-restore.json');
const readRecord = () => { try { return JSON.parse(readFileSync(RECORD, 'utf8')); } catch { return null; } };

const CHAR = '11111111-2222-3333-4444-555555555555';
const TOKEN = fakeJwt({ sub: 'user-1', email: 'reader@example.com' });
const ORIGINAL = { source: 'openai', selected_proxy_config_id: 'user-preset', generation_settings: { context_length: 8000, temperature: 0.8 } };
const detail = {
    id: CHAR, name: 'Aria', chat_name: 'Aria', allow_proxy: true, showdefinition: false, personality: '',
    scripts: [], description: 'A knight.', first_message: 'Hello there.',
};
const sys = (lore = '') => `[System note]\n<Aria's Persona>\nAria is a knight of the keep.\n</Aria's Persona>\n<Scenario>\nThe keep at dusk.\n</Scenario>\n${lore}`;
const prompt = (lore, user) => JSON.stringify({ messages: [{ role: 'system', content: sys(lore) }, { role: 'assistant', content: 'Hello there.' }, { role: 'user', content: user }] });
const ALWAYS = 'The keep never sleeps, and its bells ring at every hour of the night.';
const TRIGGERED = 'The Frostfang Blade is a legendary sword that never dulls in battle.';
// Enough lore to reach JanitorAI's cap under either token count (tiktoken or the length/3 estimate).
const huge = (tag) => Array.from({ length: 9000 }, (_, i) => `${tag} entry ${i} tells of old roads and quiet rivers.`).join(' ');
const EXTRA = Array.from({ length: 64 }, (_, i) => `Paragraph ${i} names the hall of ${i}.`).join('\n\n');

const site = fakeJanitor({ detail });
const browser = await startFakeBrowser(site);
const { routes } = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
after(() => browser.close());

function reset({ promptFor } = {}) {
    Object.assign(site, {
        settings: structuredClone(ORIGINAL), presets: [{ id: 'user-preset', name: 'My preset' }], profile: { name: 'Reader', profile: 'tall' },
        cookies: [], log: [], sent: [], fail: () => false, die: () => false, before: null, loginForm: false, onLoginClick: null,
        promptFor: promptFor || ((t) => (t === '.' ? prompt(ALWAYS, t) : prompt(`${ALWAYS}\n\n${TRIGGERED}`, t))),
    });
    site.personas.clear();
    site.chats.clear();
}
const lore = (body = {}) => call(routes, 'POST /janitorai-lore-capture', {
    body: { characterId: CHAR, token: TOKEN, endpoint: browser.endpoint, jobId: `lore_${Math.random()}`, ...body },
});
const accountIsClean = () => {
    assert.deepEqual(site.settings, ORIGINAL);
    assert.deepEqual(site.presets.map(p => p.id), ['user-preset']);
    assert.equal(site.personas.size, 0);
    assert.equal(site.chats.size, 0);
    assert.equal(site.profile.name, 'Reader');
};

// ---------------------------------------------------------------------------------------- C2

test('C2: a browser that is already signed in gets signedIn back, never its session cookie', async () => {
    reset();
    site.cookies = [sessionCookie(TOKEN)];
    const r = await call(routes, 'POST /janitorai-browser-login', { body: { endpoint: browser.endpoint, email: 'x', password: 'x' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.signedIn, true);
    assert.equal(r.body.session, undefined);
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes(TOKEN.split('.')[1]) && !text.includes(site.cookies[0].value.slice(8, 40)), 'session leaked');
});

test('C2: a browser already signed in to the account whose email was typed hands that session to CL', async () => {
    // Same rule as a fresh sign-in: CL adopts the session only for the account the user named.
    reset();
    site.cookies = [sessionCookie(TOKEN)];
    const r = await call(routes, 'POST /janitorai-browser-login', { body: { endpoint: browser.endpoint, email: ' Reader@Example.com', password: 'pw' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.alreadySignedIn, true);
    assert.equal(r.body.session, site.cookies[0].value);
});

test('C2: a fresh sign-in returns the session only when it belongs to the email just used', async () => {
    reset();
    site.loginForm = true;
    // Someone else's session lands in the shared cookie store while this sign-in runs.
    site.onLoginClick = () => { site.cookies = [sessionCookie(fakeJwt({ sub: 'user-2', email: 'other@example.com' }))]; };
    let r = await call(routes, 'POST /janitorai-browser-login', { body: { endpoint: browser.endpoint, email: 'reader@example.com', password: 'pw' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.session, undefined);

    reset();
    site.loginForm = true;
    site.onLoginClick = () => { site.cookies = [sessionCookie(TOKEN)]; };
    r = await call(routes, 'POST /janitorai-browser-login', { body: { endpoint: browser.endpoint, email: 'Reader@Example.com ', password: 'pw' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(typeof r.body.session, 'string');
    assert.equal(r.body.signedIn, true);
});

// ---------------------------------------------------------------------------------------- I2

test('I2: a complete capture says so, and returns its step log', async () => {
    reset();
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.lorebook.text, /Frostfang Blade/);
    assert.deepEqual(r.body.lorebook.incomplete, []);
    assert.ok(Array.isArray(r.body.steps) && r.body.steps.some(s => /composer ready/.test(s)), 'steps missing');
    accountIsClean();
});

test('I2: a trigger that was never captured is flagged trigger-failed', async () => {
    reset({ promptFor: (t) => (t === '.' ? prompt(ALWAYS, t) : 'Too many requests') });
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.lorebook.incomplete.map(i => i.reason), ['trigger-failed']);
    assert.match(r.body.lorebook.incomplete[0].detail, /\w/);
    accountIsClean();
});

test('I2: a "." probe that alone fills the lore budget is flagged probe-saturated', async () => {
    reset({ promptFor: (t) => prompt(huge('Always'), t) });
    const r = await lore({ trigger: { extra: EXTRA } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.lorebook.incomplete.map(i => i.reason), ['probe-saturated']);
});

test('I2: pieces left unsent at the split limit are flagged split-limit with their count', async () => {
    reset({ promptFor: (t) => (t === '.' ? prompt(ALWAYS, t) : prompt(huge('Fired'), t)) });
    const r = await lore({ trigger: { extra: EXTRA } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const limit = r.body.lorebook.incomplete.find(i => i.reason === 'split-limit');
    assert.ok(limit, JSON.stringify(r.body.lorebook.incomplete));
    assert.match(limit.detail, /\d+ (piece|pieces)/);
    accountIsClean();
});

test('I2: a split pass that captured nothing is flagged pass-empty', async () => {
    let passes = 0;
    reset({
        promptFor: (t) => {
            if (t === '.') return prompt(ALWAYS, t);
            if (t.includes('Paragraph 0 ') && t.includes('Paragraph 63 ')) return prompt(huge('Fired'), t);   // the whole trigger
            return ++passes === 1 ? 'Too many requests' : prompt(TRIGGERED, t);
        },
    });
    const r = await lore({ trigger: { extra: EXTRA } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.lorebook.incomplete.map(i => i.reason), ['pass-empty']);
    assert.match(r.body.lorebook.incomplete[0].detail, /1 /);
});

// ---------------------------------------------------------------------------------------- I3

test('I3: the restore record is on disk before the account is changed, and gone after a clean restore', async () => {
    reset();
    let seenAtFirstChange = undefined;
    site.before = (method) => {
        if (method !== 'GET' && seenAtFirstChange === undefined) seenAtFirstChange = readRecord()?.accounts?.['user-1'] ?? null;
    };
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(seenAtFirstChange, 'no record when the first change was sent');
    assert.equal(seenAtFirstChange.settings.source, 'openai');
    assert.equal(seenAtFirstChange.settings.generation.context_length, 8000);
    assert.equal(readRecord()?.accounts?.['user-1'], undefined);
    assert.equal(r.body.restoreFailed, undefined);
});

test('I3: a capture killed half way reports restoreFailed, and the next run puts the account back first', async () => {
    reset();
    site.die = (method, text) => method === 'SEND' && text !== '.';
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.ok(r.body.restoreFailed?.manual?.length, JSON.stringify(r.body));
    assert.match(r.body.restoreFailed.manual.join(' '), /API settings/);
    assert.equal(site.settings.source, 'proxy', 'the fake should still be in capture mode');
    assert.ok(readRecord()?.accounts?.['user-1'], 'record kept for a later replay');

    site.die = () => false;
    const again = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    accountIsClean();
    assert.equal(readRecord()?.accounts?.['user-1'], undefined);
});

test('I3: a restore JanitorAI refuses is reported as restoreFailed in an ok answer, and retried', async () => {
    reset();
    site.fail = (method, path, body) => method === 'PATCH' && path === '/hampter/api-settings' && body?.source === 'openai';
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.match(r.body.restoreFailed.manual.join(' '), /"openai"/);
    assert.equal(r.body.restoreFailed.willRetry, true);
    site.fail = () => false;
    const again = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(again.status, 200);
    accountIsClean();
});

test('I3: Stop cancels a running capture and answers only after its cleanup', async () => {
    reset({ promptFor: (t) => (t === '.' ? prompt(ALWAYS, t) : null) });   // the trigger is never answered
    const order = [];
    const running = lore({ trigger: { extra: 'Frostfang' } }).then(r => { order.push('capture'); return r; });
    for (let i = 0; i < 400 && site.sent.length < 2; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(site.sent.length, 2, 'trigger never sent');
    const stop = await call(routes, 'POST /janitorai-managed/stop', { body: {} });
    order.push('stop');
    assert.equal(stop.status, 200);
    assert.equal(stop.body.stopped, 1);
    assert.equal(stop.body.cleanupFinished, true);
    const r = await running;
    assert.equal(r.status, 499);
    assert.deepEqual(order, ['capture', 'stop']);
    accountIsClean();
});

test('I3: a record left by a killed server is replayed at the next plugin start', async () => {
    reset();
    site.settings = { source: 'proxy', selected_proxy_config_id: 'preset-99', generation_settings: { context_length: 0 } };
    site.presets.push({ id: 'preset-99', name: 'abcd1234' });
    site.personas.set('persona-99', 'SENTINEL99');
    site.cookies = [sessionCookie(TOKEN)];
    mkdirSync(join(DATA, '_cl-helper'), { recursive: true });
    writeFileSync(RECORD, JSON.stringify({ accounts: { 'user-1': {
        at: Date.now(), account: 'user-1', characterId: CHAR, browser: { kind: 'endpoint', endpoint: browser.endpoint },
        settings: { source: 'openai', presetKey: 'selected_proxy_config_id', presetValue: 'user-preset', generation: ORIGINAL.generation_settings },
        switched: true, sentinel: 'SENTINEL99', personaId: 'persona-99', preset: { name: 'abcd1234', id: 'preset-99' }, profile: null, chatIds: [],
    } } }));
    await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
    for (let i = 0; i < 300 && readRecord()?.accounts?.['user-1']; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(readRecord()?.accounts?.['user-1'], undefined, 'record not replayed');
    accountIsClean();
});

test('I3: an account still waiting to be put back is listed in the browser status, with the manual steps', async () => {
    reset();
    site.die = (method, text) => method === 'SEND' && text !== '.';
    await lore({ trigger: { extra: 'Frostfang' } });
    const st = await call(routes, 'GET /janitorai-managed/status');
    assert.equal(st.body.pendingRestore.length, 1, JSON.stringify(st.body));
    assert.equal(st.body.pendingRestore[0].characterId, CHAR);
    assert.match(st.body.pendingRestore[0].manual.join(' '), /API settings/);
    site.die = () => false;
    await lore({ trigger: { extra: 'Frostfang' } });
    assert.deepEqual((await call(routes, 'GET /janitorai-managed/status')).body.pendingRestore, []);
    accountIsClean();
});

test('I3: a fresh account\'s seeded profile name is put back by the next run after a kill', async () => {
    reset();
    site.profile = { name: '', profile: 'short' };
    site.die = (method, text) => method === 'SEND' && text !== '.';
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 502);
    assert.match(r.body.restoreFailed.manual.join(' '), /profile/);
    assert.notEqual(site.profile.name, '');
    site.die = () => false;
    const again = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(site.profile, { name: '', profile: 'short' });
    assert.deepEqual(site.settings, ORIGINAL);
});

test('re-review Minor 7: a public card that writes its name literally keeps its lines out of the lorebook', async () => {
    const persona = 'Name: Aria\nAge: 25\nAria is a tall woman who loves the sea and old songs.\nLikes: cats';
    const own = (lore, user) => JSON.stringify({ messages: [
        { role: 'system', content: `[System note]\n<Aria's Persona>\n${persona}\n</Aria's Persona>\n${lore}` },
        { role: 'assistant', content: 'Hello there.' }, { role: 'user', content: user }] });
    reset({ promptFor: (t) => (t === '.' ? own(ALWAYS, t) : own(`${ALWAYS}\n\n${TRIGGERED}`, t)) });
    site.detail = { ...detail, showdefinition: true, personality: persona };
    try {
        const r = await lore({ trigger: { extra: 'Frostfang' } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual(r.body.lorebook.injected, []);
        assert.doesNotMatch(r.body.lorebook.text, /Name:|Likes: cats|tall woman/);
        assert.match(r.body.lorebook.text, /Frostfang/);
    } finally {
        site.detail = detail;
    }
});

// ------------------------------------------------------------------- second wave: replay per field

/** Runs a capture that dies at the trigger, leaving the account in capture mode and a record. */
async function killedRun() {
    site.die = (method, text) => method === 'SEND' && text !== '.';
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 502);
    site.die = () => false;
    return readRecord().accounts['user-1'];
}

test('re-review Minor 3: the replay leaves a source the user switched themselves, and puts back what is still capture mode', async () => {
    reset();
    const rec = await killedRun();
    site.settings.source = 'janitor';   // the user picked another API by hand; the dead preset and context 0 stay
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(site.settings, { ...ORIGINAL, source: 'janitor' });
    assert.ok(!site.presets.some(p => p.id === rec.preset.id), 'dead preset left');
    assert.ok(r.body.steps.some(s => /left the API source as you set it/.test(s)), r.body.steps.join('\n'));
});

test('re-review Minor 3: a context length still at 0 is put back even after the user re-selected their own preset', async () => {
    reset();
    await killedRun();
    site.settings.selected_proxy_config_id = 'user-preset';   // re-selected by hand; source proxy and context 0 stay
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    accountIsClean();
});

test('re-review Minor 4: a new run keeps what a partly replayed record could not delete', async () => {
    reset();
    const rec = await killedRun();
    const oldPersona = rec.personaId;
    const oldChat = rec.chatIds[0];
    assert.ok(oldPersona && oldChat);
    site.fail = (method, path) => method === 'DELETE' && (path === `/hampter/personas/${oldPersona}` || path === `/hampter/chats/${oldChat}`);
    const r = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.restoreFailed, 'the leftovers must be reported');
    const kept = readRecord().accounts['user-1'];
    assert.ok(kept.chatIds.includes(oldChat), JSON.stringify(kept));
    assert.ok(kept.leftovers.personas.some(p => p.id === oldPersona), JSON.stringify(kept));
    site.fail = () => false;
    const again = await lore({ trigger: { extra: 'Frostfang' } });
    assert.equal(again.status, 200);
    accountIsClean();
    assert.equal(readRecord()?.accounts?.['user-1'], undefined);
});

test('re-review Minor 4: a restore record older than 7 days is dropped at start', async () => {
    mkdirSync(join(DATA, '_cl-helper'), { recursive: true });
    const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
    writeFileSync(RECORD, JSON.stringify({ accounts: { 'user-9': {
        at: old, account: 'user-9', characterId: CHAR, browser: null, settings: { source: 'openai', presetKey: 'selected_proxy_config_id', presetValue: null, generation: { context_length: 1 } },
        switched: true, sentinel: 'OLD', personaId: null, preset: { name: 'x', id: 'p' }, profile: null, chatIds: [],
    } } }));
    const fresh = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
    const st = await call(fresh.routes, 'GET /janitorai-managed/status');
    assert.deepEqual(st.body.pendingRestore, []);
    assert.equal(readRecord()?.accounts?.['user-9'], undefined);
});

test('a restore record that turns 7 days old while cl-helper keeps running is given up too', async () => {
    mkdirSync(join(DATA, '_cl-helper'), { recursive: true });
    const sixDays = Date.now() - 6 * 24 * 60 * 60 * 1000;
    writeFileSync(RECORD, JSON.stringify({ accounts: { 'user-8': {
        at: sixDays, account: 'user-8', characterId: CHAR, browser: null, settings: { source: 'openai', presetKey: 'selected_proxy_config_id', presetValue: null, generation: { context_length: 1 } },
        switched: true, sentinel: 'OLD', personaId: null, preset: { name: 'x', id: 'p' }, profile: null, chatIds: [],
    } } }));
    const fresh = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
    assert.equal((await call(fresh.routes, 'GET /janitorai-managed/status')).body.pendingRestore.length, 1);
    const realNow = Date.now;
    Date.now = () => realNow() + 2 * 24 * 60 * 60 * 1000;
    try {
        const st = await call(fresh.routes, 'GET /janitorai-managed/status');
        assert.deepEqual(st.body.pendingRestore, []);
    } finally { Date.now = realNow; }
    assert.equal(readRecord()?.accounts?.['user-8'], undefined);
});

test('a persona whose create was still in flight when the run died is found by its name and deleted', async () => {
    reset();
    mkdirSync(join(DATA, '_cl-helper'), { recursive: true });
    site.personas.set('persona-mine', 'Me');
    site.personas.set('persona-99', 'ZQXWVUTSRQ');
    writeFileSync(RECORD, JSON.stringify({ accounts: { 'user-1': {
        at: Date.now() - 60000, account: 'user-1', characterId: CHAR, browser: null,
        settings: { source: 'openai', presetKey: 'selected_proxy_config_id', presetValue: 'user-preset', generation: { context_length: 8000 } },
        switched: false, sentinel: 'ZQXWVUTSRQ', personaId: null, personaCreating: true, preset: null, profile: null, chatIds: [],
    } } }));
    const fresh = await loadPluginFrom(copyPlugin(join(tempDir(), 'cl-helper')));
    const r = await call(fresh.routes, 'POST /janitorai-lore-capture', {
        body: { characterId: CHAR, token: TOKEN, endpoint: browser.endpoint, jobId: 'lore_persona', trigger: { extra: 'Frostfang' } },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([...site.personas.entries()], [['persona-mine', 'Me']]);
    assert.equal(readRecord()?.accounts?.['user-1'], undefined);
});

test('re-review Minor 2: /janitorai-extract takes a job id and stops on /janitorai-recover-cancel', async () => {
    reset({ promptFor: () => null });   // the "." send is never answered
    const jobId = 'ext_cancel_1';
    const running = call(routes, 'POST /janitorai-extract', { body: { characterId: CHAR, token: TOKEN, endpoint: browser.endpoint, jobId } });
    for (let i = 0; i < 400 && site.sent.length < 1; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(site.sent.length, 1, 'the probe was never sent');
    const c = await call(routes, 'POST /janitorai-recover-cancel', { body: { jobId } });
    assert.equal(c.body.running, true);
    const started = Date.now();
    const r = await running;
    assert.ok(Date.now() - started < 10000, 'the cancel did not reach the run');
    assert.equal(r.status, 499, JSON.stringify(r.body));
    accountIsClean();
    const bad = await call(routes, 'POST /janitorai-extract', { body: { characterId: CHAR, jobId: 'x'.repeat(65) } });
    assert.equal(bad.status, 400);
});
