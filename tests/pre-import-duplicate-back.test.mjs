// Back (or Escape) on CL's pre-import duplicate warning closes it through the overlay registry. That
// close must answer the warning as the user's Skip, or the import waiting on it never ends.
// Runs app/library.js's own dialog code and registry line in a sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../app/library.js', import.meta.url), 'utf8');
const between = (from, to) => {
    const a = src.indexOf(from);
    const b = src.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `library.js no longer has ${from} ... ${to}`);
    return src.slice(a, b);
};
const dialog = between('let preImportPendingChar = null;', '// Pre-Import Modal Event Listeners');
const registryLines = src.split('\n').filter(l => /^const _hideClModalVisible =/.test(l) || /registerOverlay\?\.\(\{ id: 'preImportDuplicateModal'/.test(l));
assert.equal(registryLines.length, 2, 'the duplicate warning is no longer registered as an overlay');

function sandbox() {
    const els = new Map();
    const el = (id) => {
        if (!els.has(id)) {
            const cls = new Set();
            els.set(id, { innerHTML: '', classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) } });
        }
        return els.get(id);
    };
    const overlays = new Map();
    const ctx = {
        document: { getElementById: el },
        hydrateCharacter: async () => {},
        getCharField: (c, f) => c[f] || '',
        getCharacterAvatarStThumbUrl: (a) => `/thumb/${a}`,
        estimateTokens: () => 100,
        escapeHtml: (s) => String(s),
        Promise,
    };
    ctx.window = { registerOverlay: (o) => overlays.set(o.id, o), ProviderRegistry: null };
    vm.createContext(ctx);
    vm.runInContext(`${dialog}\n${registryLines.join('\n')}\nthis.show = showPreImportDuplicateWarning;`, ctx);
    return { ctx, overlays, el };
}

test('closing the duplicate warning through the overlay registry answers it as Skip', async () => {
    const { ctx, overlays, el } = sandbox();
    const answer = ctx.show({ name: 'Ysolde', creator: 'maker', fullPath: 'x', avatarUrl: '/a.png' },
        [{ char: { avatar: 'Ysolde.png', name: 'Ysolde', creator: 'maker' }, score: 90, confidence: 'high', matchReason: 'same name' }]);
    await new Promise(r => setTimeout(r, 0));
    assert.ok(el('preImportDuplicateModal').classList.contains('visible'));
    overlays.get('preImportDuplicateModal').close(el('preImportDuplicateModal'));
    const settled = await Promise.race([answer, new Promise(r => setTimeout(() => r('never'), 200))]);
    assert.notEqual(settled, 'never', 'Back hid the warning but the import waiting on it never ended');
    assert.equal(settled.choice, 'skip');
    assert.equal(el('preImportDuplicateModal').classList.contains('visible'), false);
});

test('closing it when no warning is waiting does nothing harmful', () => {
    const { overlays, el } = sandbox();
    assert.doesNotThrow(() => overlays.get('preImportDuplicateModal').close(el('preImportDuplicateModal')));
});
