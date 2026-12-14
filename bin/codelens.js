#!/usr/bin/env node

import path from 'node:path';
import fs from 'node:fs';
import { runProjectAnalysis } from '../src/core/analyzer.js';

const parseCliArgs = (argv) => {
  const args = {
    target: null,
    coverage: false,
    json: false,
    ci: false,
    maxCycles: 0,
    minScore: 0,
    minCoverage: 0
  };

  for (const raw of argv) {
    if (raw === '--coverage' || raw === '-c') {
      args.coverage = true;
    } else if (raw === '--json') {
      args.json = true;
    } else if (raw === '--ci') {
      args.ci = true;
    } else if (raw.startsWith('--max-cycles=')) {
      args.maxCycles = Math.max(0, Number(raw.split('=')[1]) || 0);
    } else if (raw.startsWith('--min-score=')) {
      args.minScore = Math.max(0, Math.min(100, Number(raw.split('=')[1]) || 0));
    } else if (raw.startsWith('--min-coverage=')) {
      args.minCoverage = Math.max(0, Math.min(100, Number(raw.split('=')[1]) || 0));
    } else if (raw === '--help' || raw === '-h') {
      console.log(`
Code Lens v2 — Architectural Quality Auditor

Usage:
  clens [path] [options]

Options:
  --coverage, -c          Run native Node V8 test coverage (or ingest lcov.info)
  --json                  Emit machine-readable JSON report
  --ci                    Exit non-zero if quality gates fail
  --max-cycles=<N>        Max allowed cycles in --ci mode (default: 0)
  --min-score=<N>         Min required Health Score 0..100 in --ci mode (default: 0)
  --min-coverage=<N>      Min required line coverage % in --ci mode (default: 0)
  --help, -h              Show this help
`);
      process.exit(0);
    } else if (!raw.startsWith('-') && !args.target) {
      args.target = raw;
    }
  }
  return args;
};

const cli = parseCliArgs(process.argv.slice(2));
const targetDir = cli.target ? path.resolve(cli.target) : process.cwd();

if (!fs.existsSync(targetDir)) {
  console.error(`❌ Path does not exist: ${targetDir}`);
  process.exit(1);
}

const report = runProjectAnalysis(targetDir, {
  runCoverage: cli.coverage,
  includeGitChurn: true
});

if (cli.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const { meta, analysis } = report;
  const { health, moduleCycles, symbolCycles, deadCode, duplicates, hygieneIssues, coverage, testPairing, hotspots } = analysis;

  console.log(`\n================================================================`);
  console.log(`🔍 CODE LENS v2 REPORT — ${meta.projectName} (${meta.durationMs}ms)`);
  console.log(`================================================================`);
  console.log(`Health Score:        ${health.score}/100 (Grade ${health.grade})`);
  console.log(`Source / Test files: ${meta.prodFilesCount} src | ${meta.testFilesCount} tests | ${analysis.stats.totalCodeLoc} code LOC`);
  console.log(`Module graph:        ${analysis.stats.moduleDependencies} imports | ${analysis.stats.maxLayer + 1} DAG layers`);
  console.log(`Call graph:          ${analysis.stats.totalNodes} symbols | ${analysis.stats.totalEdges} edges`);
  console.log(`Cycles:              ${moduleCycles.length} module | ${symbolCycles.length} symbol`);
  console.log(`Dead symbols:        ${deadCode.deadNodes.length} (${(deadCode.deadRatio * 100).toFixed(1)}%) | Orphan files: ${deadCode.orphanFiles.length}`);
  console.log(`Duplication:         ${duplicates.totalBlocks} blocks (${duplicates.duplicationPct}%)`);
  console.log(`Hygiene issues:      ${hygieneIssues.length}`);
  if (coverage.available && coverage.summary) {
    console.log(`Coverage (${coverage.source}):   ${coverage.summary.linePct}% lines | ${coverage.summary.branchPct ?? 'n/a'}% branches | ${coverage.summary.funcPct ?? 'n/a'}% funcs`);
  } else {
    console.log(`Test pairing:        ${testPairing.pairedSourceFiles}/${testPairing.totalSourceFiles} files (${testPairing.testPairingPct}%) — run with --coverage for V8 line stats`);
  }

  console.log('\n📊 Health Pillars:');
  for (const p of health.pillars) {
    console.log(`  - ${p.label.padEnd(24)} ${String(p.score).padStart(4)}/${p.max} (${p.pct}%)`);
  }

  if (moduleCycles.length > 0 || symbolCycles.length > 0) {
    console.log(`\n🔴 CYCLES DETECTED (${moduleCycles.length} module, ${symbolCycles.length} symbol):`);
    [...moduleCycles, ...symbolCycles].slice(0, 12).forEach((c, idx) => {
      console.log(`  [${idx + 1}] (${c.level}, len ${c.length}): ${c.cycle.join(' -> ')}`);
    });
  } else {
    console.log('\n✅ Zero circular dependencies detected (100% DAG)!');
  }

  if (hotspots.length > 0) {
    console.log('\n🔥 Top Risk Hotspots:');
    console.table(
      hotspots.slice(0, 8).map((h) => ({
        File: h.file,
        Risk: h.hotspotScore,
        CRAP: h.crapScore,
        McCabe: h.maxCyclomatic,
        Nest: h.maxNesting,
        LOC: h.codeLoc,
        Blast: h.blastRadius,
        Cov: h.coverageLinePct !== null ? `${h.coverageLinePct}%` : (h.hasMatchingTest ? 'paired' : 'none')
      }))
    );
  }

  if (deadCode.deadNodes.length > 0) {
    console.log(`\n💀 Dead Code Candidates (${deadCode.deadNodes.length}):`);
    console.table(
      deadCode.deadNodes.slice(0, 15).map((d) => ({
        File: d.file,
        Symbol: d.name,
        Type: d.type,
        Line: d.line
      }))
    );
  }

  if (duplicates.blocks.length > 0) {
    console.log(`\n♻️ Duplicate Blocks (${duplicates.totalBlocks}):`);
    duplicates.blocks.slice(0, 8).forEach((b, idx) => {
      console.log(`  [${idx + 1}] ${b.matchedLines} lines: ${b.fileA}:${b.startLineA}-${b.endLineA} <-> ${b.fileB}:${b.startLineB}-${b.endLineB}`);
    });
  }

  if (hygieneIssues.length > 0) {
    console.log(`\n🧹 Hygiene Issues (${hygieneIssues.length}):`);
    hygieneIssues.slice(0, 12).forEach((i) => {
      console.log(`  [${i.severity.toUpperCase()}] ${i.file}:${i.line} (${i.rule}) — ${i.message}`);
    });
  }

  console.log('\n🚀 Launch interactive UI: npm run dev\n');
}

if (cli.ci) {
  const failures = [];
  const totalCycles = report.analysis.cycles.length;
  if (totalCycles > cli.maxCycles) {
    failures.push(`Cycles ${totalCycles} > allowed ${cli.maxCycles}`);
  }
  if (report.analysis.health.score < cli.minScore) {
    failures.push(`Health Score ${report.analysis.health.score} < minimum ${cli.minScore}`);
  }
  if (cli.minCoverage > 0) {
    const linePct = report.analysis.coverage.available ? (report.analysis.coverage.summary?.linePct ?? 0) : 0;
    if (linePct < cli.minCoverage) {
      failures.push(`Line Coverage ${linePct}% < minimum ${cli.minCoverage}%`);
    }
  }
  if (failures.length > 0) {
    console.error(`❌ CI Quality Gate Failed:\n  - ${failures.join('\n  - ')}`);
    process.exit(2);
  }
}
