// The embedded panel (CL in an iframe on SillyTavern's page) and a host that owns the Back button
// (the Jiuguan CL app): Back closes the panel's top layer, or the panel when nothing is open in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFunctions } from './helpers/extract-functions.mjs';

const INDEX = new URL('../index.js', import.meta.url);

function panel({ shown = true, closes = false, hook = true } = {}) {
    const calls = [];
    const container = { style: { display: shown ? 'block' : 'none' } };
    const frameWindow = hook ? { clCloseTopLayer: () => { calls.push('clCloseTopLayer'); if (closes === 'throw') throw new Error('x'); return closes; } } : {};
    const ctx = loadFunctions(INDEX, ['embeddedBack', 'isEmbeddedActive', 'hideEmbedded'], {
        document: { getElementById: () => null },
        setActivePaneHighlight: (on) => calls.push(`highlight ${on}`),
        console: { warn() {} },
        EXTENSION_NAME: 'Character Library',
    }, `let _iframeContainer = null; let _iframe = null; let _embeddedVisible = false;
        globalThis.__set = (v) => { _iframeContainer = v._iframeContainer; _iframe = v._iframe; _embeddedVisible = v._embeddedVisible; };`);
    ctx.__set({ _iframeContainer: container, _iframe: { contentWindow: frameWindow }, _embeddedVisible: shown });
    return { ctx, calls, container };
}

test('with the panel showing and a layer open in it, Back closes that layer and the panel stays', () => {
    const { ctx, calls, container } = panel({ closes: true });
    assert.equal(ctx.embeddedBack(), true);
    assert.deepEqual(calls, ['clCloseTopLayer']);
    assert.equal(container.style.display, 'block');
});

test('with nothing open in the panel, Back closes the panel', () => {
    const { ctx, calls, container } = panel({ closes: false });
    assert.equal(ctx.embeddedBack(), true);
    assert.equal(container.style.display, 'none');
    assert.deepEqual(calls, ['clCloseTopLayer', 'highlight false']);
});

test('a panel that is not showing leaves Back to SillyTavern', () => {
    const { ctx, calls } = panel({ shown: false });
    assert.equal(ctx.embeddedBack(), false);
    assert.deepEqual(calls, []);
});

test('a panel whose hook throws stays as it is (CL\'s contract: a throw means stay)', () => {
    const { ctx, container } = panel({ closes: 'throw' });
    assert.equal(ctx.embeddedBack(), true);
    assert.equal(container.style.display, 'block');
});

test('a panel page without the hook (desktop layout) is closed by Back', () => {
    const { ctx, container } = panel({ hook: false });
    assert.equal(ctx.embeddedBack(), true);
    assert.equal(container.style.display, 'none');
});
