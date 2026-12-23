import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The Android app (Jiuguan CL) asks window.clHasOpenLayer() on Back: an open layer means one history
// step (the #g guard handler closes it), nothing open means go straight back to SillyTavern.
// library-mobile.js is one large DOM IIFE with no test harness, so this pins the wiring in its source.
const src = readFileSync(new URL('../app/library-mobile.js', import.meta.url), 'utf8');

test('the back-button setup exposes hasOpenModals as window.clHasOpenLayer', () => {
    const at = src.indexOf('window.pushOverlayGuard = pushGuard;');
    assert.ok(at > 0, 'pushOverlayGuard assignment not found');
    const defined = src.indexOf('function hasOpenModals()', at);
    const exposed = src.indexOf('window.clHasOpenLayer = hasOpenModals;', at);
    assert.ok(defined > 0 && exposed > defined, 'clHasOpenLayer must be assigned after hasOpenModals is defined');
});

test('teardown restores clHasOpenLayer like the other globals it assigns', () => {
    const snapshot = /const g = \{[^}]*\}/s.exec(src);
    assert.ok(snapshot, 'global snapshot not found');
    assert.match(snapshot[0], /clHasOpenLayer: window\.clHasOpenLayer/);
});
