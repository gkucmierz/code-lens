import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractVueParts } from '../../src/core/parser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('code-lens — AST Parser & Production Self-Graph Hygiene', async (t) => {
  await t.test('extractVueParts extracts custom template components and script offset cleanly', () => {
    const vueSrc = `<template>\n  <div><GraphCanvas /><NanoSwitch /></div>\n</template>\n<script setup>\nconst x = 1;\n</script>`;
    const parts = extractVueParts(vueSrc);
    assert.deepEqual(parts.templateComponents.sort(), ['GraphCanvas', 'NanoSwitch']);
    assert.ok(parts.scriptContent.includes('const x = 1;'));
  });

  await t.test('keeps @gkucmierz/local-seal in package.json and zero raw typeof in vite.config.js', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(pkg.dependencies['@gkucmierz/local-seal']);
    assert.equal(pkg.private, true);
    assert.equal(pkg.license, 'UNLICENSED');
    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
    assert.ok(!viteCfg.includes('typeof '));
  });
});
