import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractVueParts, parseFileSymbols, scanDirectoryFiles } from '../../src/core/parser.js';
import { buildDualGraphs, buildCallGraph } from '../../src/core/graph.js';
import { detectCycles, analyzeGraph, runProjectAnalysis } from '../../src/core/analyzer.js';
import {
  parseLcovContent,
  parseIstanbulJson,
  parseNodeTestCoverageOutput,
  parseUncoveredLinesSpec
} from '../../src/core/coverage.js';
import { detectDuplicateBlocks } from '../../src/core/quality.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const withTempProject = (filesMap, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-lens-test-'));
  try {
    for (const [rel, content] of Object.entries(filesMap)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf-8');
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('code-lens v2 — AST Parser, Vue SFC, Dual Graphs, Cycles, Coverage & Quality', async (t) => {
  await t.test('extractVueParts extracts custom components, template handlers, script offset, and scoped :global hygiene', () => {
    const vueSrc = `<script setup>
import NanoSwitch from '@gkucmierz/nano-ui';
const runScan = () => {};
const isReady = true;
</script>
<template>
  <div v-if="isReady">
    <GraphCanvas />
    <NanoSwitch @click="runScan" />
  </div>
</template>
<style scoped>
:global(.bad) { color: red; }
</style>`;
    const parts = extractVueParts(vueSrc);
    assert.deepEqual(parts.templateComponents.sort(), ['GraphCanvas', 'NanoSwitch']);
    assert.ok(parts.templateIdentifiers.includes('runScan'));
    assert.ok(parts.templateIdentifiers.includes('isReady'));
    assert.ok(parts.scriptContent.includes('const runScan'));
    assert.equal(parts.hasScopedGlobal, true);
    assert.equal(parts.scopedGlobalLines.length, 1);
  });

  await t.test('detects BOTH module-level circular imports and symbol-level mutual recursion via @gkucmierz/algorithms', () => {
    withTempProject(
      {
        'package.json': JSON.stringify({ name: 'cycle-fixture', main: 'src/index.js' }),
        'src/index.js': `import { alpha } from './a.js';\nexport const start = () => alpha(1);\nstart();\n`,
        'src/a.js': `import { beta } from './b.js';\nexport function alpha(n) { return n > 0 ? beta(n - 1) : 0; }\n`,
        'src/b.js': `import { alpha } from './a.js';\nexport function beta(n) { return n > 0 ? alpha(n - 1) : 1; }\n`
      },
      (dir) => {
        const report = runProjectAnalysis(dir, { includeGitChurn: false });
        assert.equal(report.analysis.moduleCycles.length, 1, 'must detect 1 module import cycle');
        assert.deepEqual(report.analysis.moduleCycles[0].cycle, ['src/a.js', 'src/b.js', 'src/a.js']);
        assert.equal(report.analysis.symbolCycles.length, 1, 'must detect 1 symbol call cycle');
        assert.equal(report.analysis.deadCode.deadNodes.length, 0, 'all symbols are reachable from src/index.js');

        // Backward-compat buildCallGraph & analyzeGraph smoke check
        const files = scanDirectoryFiles(dir);
        const parsed = files.map((f) => parseFileSymbols(f, path.relative(dir, f)));
        const cg = buildCallGraph(parsed);
        assert.equal(detectCycles(cg).length, 1);
        assert.equal(analyzeGraph(cg).cycles.length, 1);
      }
    );
  });

  await t.test('eliminates false dead code on callbacks, new Class(), barrel re-exports, and Vue template handlers', () => {
    withTempProject(
      {
        'package.json': JSON.stringify({ name: 'reach-fixture', main: 'src/main.js' }),
        'src/main.js': `import App from './App.vue';\nimport { Engine } from './barrel.js';\nconst eng = new Engine();\neng.run();\nconsole.info(App);\n`,
        'src/barrel.js': `export { Engine } from './engine.js';\n`,
        'src/engine.js': `export class Engine {\n  run() { return this.helper(); }\n  helper() { return 42; }\n}\nexport function trulyDeadFn() { return -1; }\n`,
        'src/App.vue': `<script setup>\nconst onInit = () => 1;\nconst onClickBtn = () => onInit();\n[1].map(onInit);\n</script>\n<template>\n  <button @click="onClickBtn">Go</button>\n</template>\n`
      },
      (dir) => {
        const report = runProjectAnalysis(dir, { includeGitChurn: false });
        const deadNames = report.analysis.deadCode.deadNodes.map((n) => n.name);
        assert.ok(!deadNames.includes('Engine'), 'new Engine() must be reachable via barrel re-export');
        assert.ok(!deadNames.includes('Engine.run'), 'instance method run() must be reachable');
        assert.ok(!deadNames.includes('Engine.helper'), 'this.helper() must be reachable');
        assert.ok(!deadNames.includes('onInit'), 'callback ref must be reachable');
        assert.ok(!deadNames.includes('onClickBtn'), 'Vue @click handler must be reachable');
        assert.ok(deadNames.includes('trulyDeadFn'), 'genuinely unused export must be flagged dead');
      }
    );
  });

  await t.test('measures McCabe complexity, flat else-if nesting, duplicate blocks, and hygiene rules accurately', () => {
    const repeatedBody = [
      'const alpha = normalizeInputValue(rawA);',
      'const beta = normalizeInputValue(rawB);',
      'const sum = alpha.length + beta.length;',
      'const ratio = sum > 0 ? alpha.length / sum : 0;',
      'const clamped = Math.max(0, Math.min(1, ratio));',
      'const label = clamped >= 0.5 ? "HIGH_RISK" : "LOW_RISK";',
      'return { sum, ratio: clamped, label };'
    ].join('\n');

    withTempProject(
      {
        'package.json': JSON.stringify({ name: 'quality-fixture', main: 'src/a.js' }),
        'src/a.js': `export function classify(x) {\n  if (x === 1) return 'a';\n  else if (x === 2) return 'b';\n  else if (x === 3) return 'c';\n  else if (x === 4) return 'd';\n  return typeof x === 'string' ? x : 'other';\n}\nexport function calcA(rawA, rawB) {\n${repeatedBody}\n}\n`,
        'src/b.js': `export function calcB(rawA, rawB) {\n${repeatedBody}\n}\nexport function badAlert() { alert('nope'); }\n`
      },
      (dir) => {
        const files = scanDirectoryFiles(dir);
        const parsed = files.map((f) => parseFileSymbols(f, path.relative(dir, f)));
        const aParsed = parsed.find((p) => p.file === 'src/a.js');
        const classifySym = aParsed.symbols.find((s) => s.name === 'classify');
        assert.equal(classifySym.maxNesting, 1, 'flat else-if chain must have nesting depth 1');
        assert.ok(classifySym.cyclomatic >= 6, 'McCabe complexity must count all branches + ternary');

        const dups = detectDuplicateBlocks(parsed, { minLines: 6 });
        assert.ok(dups.totalBlocks >= 1, 'must detect 7-line duplicated block across src/a.js and src/b.js');

        const report = runProjectAnalysis(dir, { includeGitChurn: false });
        const rules = report.analysis.hygieneIssues.map((i) => i.rule);
        assert.ok(rules.includes('raw-typeof'), 'must flag raw typeof usage');
        assert.ok(rules.includes('native-dialog'), 'must flag alert() usage');
        assert.ok(report.analysis.health.score >= 0 && report.analysis.health.score <= 100);
        assert.equal(report.analysis.health.pillars.length, 6);
      }
    );
  });

  await t.test('parses LCOV, Istanbul JSON, and Node V8 native coverage tables accurately', () => {
    assert.deepEqual(parseUncoveredLinesSpec('4, 10-12, 20'), [4, 10, 11, 12, 20]);

    const lcov = [
      'SF:src/core/parser.js',
      'DA:1,3',
      'DA:2,1',
      'DA:3,0',
      'DA:4,0',
      'LF:4',
      'LH:2',
      'FNF:2',
      'FNH:1',
      'BRF:4',
      'BRH:3',
      'end_of_record'
    ].join('\n');
    const parsedLcov = parseLcovContent(lcov, '/proj', '/proj');
    assert.equal(parsedLcov.available, true);
    assert.equal(parsedLcov.summary.linePct, 50);
    assert.deepEqual(parsedLcov.byFile['src/core/parser.js'].uncoveredLines, [3, 4]);

    const istanbul = {
      'src/a.js': {
        path: 'src/a.js',
        lines: { total: 10, covered: 8, pct: 80 },
        branches: { total: 4, covered: 3, pct: 75 },
        functions: { total: 2, covered: 2, pct: 100 }
      }
    };
    const parsedIst = parseIstanbulJson(istanbul, '/proj', '/proj');
    assert.equal(parsedIst.available, true);
    assert.equal(parsedIst.summary.linePct, 80);

    const nodeOut = [
      'ℹ start of coverage report',
      'ℹ ----------------------------------------------------------------',
      'ℹ file           | line % | branch % | funcs % | uncovered lines',
      'ℹ ----------------------------------------------------------------',
      'ℹ src/core       |        |          |         |',
      'ℹ   parser.js    |  85.50 |    70.00 |   90.00 | 12-14, 42',
      'ℹ all files      |  85.50 |    70.00 |   90.00 |',
      'ℹ ----------------------------------------------------------------',
      'ℹ end of coverage report'
    ].join('\n');
    const parsedNode = parseNodeTestCoverageOutput(nodeOut, '/proj', '/proj');
    assert.equal(parsedNode.available, true);
    assert.equal(parsedNode.byFile['src/core/parser.js'].linePct, 85.5);
    assert.deepEqual(parsedNode.byFile['src/core/parser.js'].uncoveredLines, [12, 13, 14, 42]);
  });

  await t.test('buildDualGraphs serializes ModuleGraph & CallGraph with adjacency maps', () => {
    withTempProject(
      {
        'src/a.js': `import { b } from './b.js';\nexport const a = () => b();\n`,
        'src/b.js': `export const b = () => 1;\n`
      },
      (dir) => {
        const files = scanDirectoryFiles(dir);
        const parsed = files.map((f) => parseFileSymbols(f, path.relative(dir, f)));
        const { moduleGraph, callGraph } = buildDualGraphs(parsed);
        assert.equal(moduleGraph.toJSON().stats.totalFiles, 2);
        assert.equal(moduleGraph.toJSON().stats.totalDependencies, 1);
        assert.equal(moduleGraph.toAdjacencyMap().get('src/a.js').length, 1);
        assert.equal(callGraph.toJSON().stats.totalFiles, 2);
        assert.ok(callGraph.toAdjacencyMap().size >= 2);
      }
    );
  });

  await t.test('keeps @gkucmierz/local-seal, @gkucmierz/algorithms, @gkucmierz/analytics and zero raw typeof in core/config', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(pkg.dependencies['@gkucmierz/local-seal']);
    assert.ok(pkg.dependencies['@gkucmierz/algorithms']);
    assert.ok(pkg.dependencies['@gkucmierz/analytics']);
    assert.equal(pkg.private, true);
    assert.equal(pkg.license, 'UNLICENSED');

    for (const rel of ['vite.config.js', 'src/core/graph.js', 'src/core/analyzer.js', 'src/core/coverage.js', 'src/core/quality.js']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(!/\btypeof\s+/.test(src), `${rel} must not use raw typeof`);
    }
  });
});
