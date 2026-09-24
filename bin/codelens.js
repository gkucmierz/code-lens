#!/usr/bin/env node

import path from 'node:path';
import fs from 'node:fs';
import { scanDirectoryFiles, parseFileSymbols } from '../src/core/parser.js';
import { buildCallGraph } from '../src/core/graph.js';
import { analyzeGraph } from '../src/core/analyzer.js';

const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();

console.log(`\n🔍 [Code Lens] Scanning directory: ${targetDir}...\n`);

if (!fs.existsSync(targetDir)) {
  console.error(`❌ Path does not exist: ${targetDir}`);
  process.exit(1);
}

const startTime = Date.now();
const files = scanDirectoryFiles(targetDir);

if (files.length === 0) {
  console.log(`⚠️ No .js, .mjs, or .vue files found in ${targetDir}`);
  process.exit(0);
}

console.log(`📂 Found ${files.length} source files (.js, .mjs, .vue). Parsing AST...`);

const parsedFiles = files.map(filePath => {
  const relPath = path.relative(targetDir, filePath);
  return parseFileSymbols(filePath, relPath);
});

const graph = buildCallGraph(parsedFiles);
const analysis = analyzeGraph(graph);
const durationMs = Date.now() - startTime;

console.log(`\n======================================================`);
console.log(`📊 CODE LENS ANALYSIS REPORT (${durationMs}ms)`);
console.log(`======================================================\n`);

console.log(`Files scanned:      ${analysis.stats.totalFiles}`);
console.log(`Symbols tracked:    ${analysis.stats.totalNodes}`);
console.log(`Call connections:   ${analysis.stats.totalEdges}`);
console.log(`Detected cycles:    ${analysis.cycles.length}`);
console.log(`Dead symbols:       ${analysis.deadCode.deadNodes.length} (${(analysis.deadCode.deadRatio * 100).toFixed(1)}%)\n`);

// 1. Report Cycles
if (analysis.cycles.length > 0) {
  console.log(`🔴 [CYCLES DETECTED] (${analysis.cycles.length})`);
  analysis.cycles.forEach((c, idx) => {
    console.log(`  [Cycle ${idx + 1}] (length: ${c.length})`);
    console.log(`    ${c.cycle.join(' \n    ↳ ')}\n`);
  });
} else {
  console.log(`✅ [CYCLES] Zero cycles detected in call graph!\n`);
}

// 2. Report Dead Code
if (analysis.deadCode.deadNodes.length > 0) {
  console.log(`💀 [DEAD CODE CANDIDATES] (${analysis.deadCode.deadNodes.length})`);
  const topDead = analysis.deadCode.deadNodes.slice(0, 30);
  console.table(
    topDead.map(d => ({
      File: d.file,
      Symbol: d.name,
      Type: d.type,
      Line: d.line,
      Reason: d.inDegree === 0 ? 'Zero references' : 'Isolated from entry'
    }))
  );
  if (analysis.deadCode.deadNodes.length > 30) {
    console.log(`  ... and ${analysis.deadCode.deadNodes.length - 30} more dead symbols.`);
  }
} else {
  console.log(`✅ [DEAD CODE] All symbols are reachable from entry points!\n`);
}

console.log(`\n🚀 Launch UI visualizer: npm run dev`);
