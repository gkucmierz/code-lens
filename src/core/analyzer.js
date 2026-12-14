import fs from 'node:fs';
import path from 'node:path';
import {
  detectDirectedCycles,
  computeTopologicalLayers,
  computeTransitiveDependents
} from '@gkucmierz/algorithms';
import { is } from '@gkucmierz/utils';
import { scanDirectoryFiles, parseFileSymbols } from './parser.js';
import { buildDualGraphs } from './graph.js';
import { collectCoverage, findNearestProjectRoot } from './coverage.js';
import {
  detectDuplicateBlocks,
  collectGitChurn,
  computeTestPairingMap,
  computeFileQualityTable,
  computeHealthScore
} from './quality.js';

const toPosix = (p) => String(p || '').split(path.sep).join('/');

const DEFAULT_ENTRY_PATTERNS = [
  'main.',
  'index.',
  'router.',
  'routes.',
  'App.vue',
  'server.',
  'cli.',
  'vite.config.',
  'bin/',
  'scripts/'
];

/**
 * Reads explicit entry points (`main`, `module`, `bin`, `exports`) from nearest `package.json`
 * and normalizes them relative to `scanRoot`.
 */
export function discoverPackageEntryFiles(scanRoot) {
  const entries = new Set();
  const absScan = path.resolve(scanRoot);
  const projectRoot = findNearestProjectRoot(absScan);
  const pkgPath = path.join(projectRoot, 'package.json');

  if (!fs.existsSync(pkgPath)) return entries;

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    const rawTargets = [];

    if (is(pkg.main, 'string')) rawTargets.push(pkg.main);
    if (is(pkg.module, 'string')) rawTargets.push(pkg.module);
    if (is(pkg.bin, 'string')) rawTargets.push(pkg.bin);
    else if (pkg.bin && is(pkg.bin, 'object')) {
      for (const val of Object.values(pkg.bin)) {
        if (is(val, 'string')) rawTargets.push(val);
      }
    }

    const collectExports = (val) => {
      if (is(val, 'string')) {
        rawTargets.push(val);
      } else if (val && is(val, 'object')) {
        for (const v of Object.values(val)) collectExports(v);
      }
    };
    if (pkg.exports) collectExports(pkg.exports);

    for (const rel of rawTargets) {
      if (rel.includes('*')) continue;
      const absTarget = path.resolve(projectRoot, rel);
      const relFromScan = toPosix(path.relative(absScan, absTarget));
      if (!relFromScan.startsWith('..')) {
        entries.add(relFromScan);
      }
    }
  } catch {
    // Malformed package.json — fall back to heuristic entry patterns
  }

  return entries;
}

/**
 * Detects directed cycles in a CallGraph or ModuleGraph using @gkucmierz/algorithms.
 * @param {CallGraph | ModuleGraph} graph
 * @returns {Array<{ cycle: string[], length: number }>}
 */
export function detectCycles(graph) {
  const adj = is(graph?.toAdjacencyMap, 'function')
    ? graph.toAdjacencyMap()
    : new Map();
  const { cycles } = detectDirectedCycles(adj);
  return cycles.map((ring) => ({
    cycle: ring,
    length: Math.max(1, ring.length - 1)
  }));
}

/**
 * Detects dead / unreachable symbols by performing Reachability Analysis from real entry points
 * (package.json entries + standard entry files + exported library APIs when scanning a library/subfolder).
 * Excludes test files from dead-code noise while letting test references remain tracked separately.
 */
export function detectDeadCode(
  graph,
  {
    entryPatterns = DEFAULT_ENTRY_PATTERNS,
    explicitEntryFiles = new Set(),
    moduleGraph = null
  } = {}
) {
  const reachable = new Set();
  const queue = [];

  const isProdNode = (node) => !node.isTest;

  const enqueue = (id) => {
    if (!reachable.has(id)) {
      reachable.add(id);
      queue.push(id);
    }
  };

  // Identify production files with 0 incoming production file imports (top-level roots/APIs)
  const rootProdFiles = new Set();
  if (moduleGraph) {
    for (const [file, modNode] of moduleGraph.nodes.entries()) {
      if (modNode.isTest) continue;
      const prodImporters = [...(moduleGraph.incoming.get(file) || [])].filter(
        (src) => !moduleGraph.nodes.get(src)?.isTest
      );
      if (prodImporters.length === 0) {
        rootProdFiles.add(file);
      }
    }
  }

  // 1. Seed reachability from explicit package.json entries & standard entry patterns
  for (const [id, node] of graph.nodes.entries()) {
    if (!isProdNode(node)) continue;
    const isExplicit = explicitEntryFiles.has(node.file);
    const isPatternEntry = entryPatterns.some((pattern) => node.file.includes(pattern));

    if (isExplicit || isPatternEntry) {
      if (node.type === 'module' || node.type === 'component' || node.isExported) {
        enqueue(id);
      }
    }
  }

  // 2. If a library / subfolder is scanned directly (e.g. `./src`), top-level exported API symbols
  // of root files that have no internal consumers inside the scanned dir are public API surfaces —
  // mark exported symbols of explicit root modules (or when no app entry exists) as seeds.
  if (queue.length === 0) {
    for (const [id, node] of graph.nodes.entries()) {
      if (!isProdNode(node)) continue;
      if (node.isExported || node.type === 'component' || node.type === 'module') {
        enqueue(id);
      }
    }
  } else if (rootProdFiles.size > 0) {
    // Also seed exported symbols in root files that belong to explicit library APIs (non-UI core modules with 0 internal importers)
    // ONLY when they are imported by tests (proving external consumption)
    if (moduleGraph) {
      for (const file of rootProdFiles) {
        const testImporters = [...(moduleGraph.incoming.get(file) || [])].filter(
          (src) => moduleGraph.nodes.get(src)?.isTest
        );
        if (testImporters.length > 0) {
          for (const [id, node] of graph.nodes.entries()) {
            if (node.file === file && node.isExported) enqueue(id);
          }
        }
      }
    }
  }

  // 3. BFS traversal along outgoing edges (plus class -> method ownership links)
  const classMethodsByClass = new Map();
  for (const [id, node] of graph.nodes.entries()) {
    if (node.type === 'method' && node.ownerClass) {
      const clsId = `${node.file}::${node.ownerClass}`;
      if (!classMethodsByClass.has(clsId)) classMethodsByClass.set(clsId, []);
      classMethodsByClass.get(clsId).push(id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    for (const edge of graph.getOutgoing(current)) {
      const targetNode = graph.getNode(edge.to);
      if (targetNode && isProdNode(targetNode)) {
        enqueue(edge.to);
      }
    }
    // Reaching a class makes its constructor reachable
    const methods = classMethodsByClass.get(current);
    if (methods) {
      for (const mId of methods) {
        if (mId.endsWith('.constructor')) enqueue(mId);
      }
    }
  }

  // 4. Collect unreachable production symbols (skip module/component container nodes if any symbol in that file is reachable)
  const filesWithReachableSymbol = new Set();
  for (const id of reachable) {
    const n = graph.getNode(id);
    if (n && n.file) filesWithReachableSymbol.add(n.file);
  }

  const prodSymbolsTotal = [...graph.nodes.values()].filter(
    (n) => isProdNode(n) && n.type !== 'module'
  ).length;

  const deadNodes = [];
  for (const [id, node] of graph.nodes.entries()) {
    if (!isProdNode(node)) continue;
    if (node.type === 'module') continue; // tracked via orphanFiles instead
    if (reachable.has(id)) continue;

    const prodIncoming = graph.getIncoming(id).filter((e) => {
      const src = graph.getNode(e.from);
      return src && isProdNode(src);
    });
    const inDegree = prodIncoming.length;
    const outDegree = graph.getOutgoing(id).length;

    deadNodes.push({
      ...node,
      inDegree,
      outDegree,
      reason: inDegree === 0
        ? 'Brak referencji przychodzących (nigdy nie wywoływany)'
        : 'Izolowana wyspa (nieosiągalny z punktów wejścia aplikacji)'
    });
  }

  deadNodes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  // Orphan production files (neither entry point nor imported by any production file)
  const orphanFiles = [];
  if (moduleGraph) {
    for (const [file, modNode] of moduleGraph.nodes.entries()) {
      if (modNode.isTest) continue;
      if (filesWithReachableSymbol.has(file)) continue;
      if (explicitEntryFiles.has(file) || entryPatterns.some((p) => file.includes(p))) continue;
      const prodImporters = [...(moduleGraph.incoming.get(file) || [])].filter(
        (src) => !moduleGraph.nodes.get(src)?.isTest
      );
      if (prodImporters.length === 0) {
        orphanFiles.push({
          file,
          codeLoc: modNode.codeLoc,
          symbolCount: modNode.symbolCount
        });
      }
    }
    orphanFiles.sort((a, b) => a.file.localeCompare(b.file));
  }

  return {
    deadNodes,
    orphanFiles,
    reachableCount: Math.max(0, prodSymbolsTotal - deadNodes.length),
    unreachableCount: deadNodes.length,
    deadRatio: prodSymbolsTotal > 0 ? Math.round((deadNodes.length / prodSymbolsTotal) * 1000) / 1000 : 0
  };
}

/**
 * Computes structural call-graph metrics.
 */
export function computeMetrics(graph) {
  let maxInDegree = 0;
  let maxOutDegree = 0;
  let mostCalledNode = null;
  let mostCallingNode = null;

  for (const [id, node] of graph.nodes.entries()) {
    if (node.isTest) continue;
    const inDeg = graph.getIncoming(id).length;
    const outDeg = graph.getOutgoing(id).length;

    if (inDeg > maxInDegree) {
      maxInDegree = inDeg;
      mostCalledNode = { ...node, inDegree: inDeg };
    }
    if (outDeg > maxOutDegree) {
      maxOutDegree = outDeg;
      mostCallingNode = { ...node, outDegree: outDeg };
    }
  }

  const prodFiles = new Set([...graph.nodes.values()].filter((n) => !n.isTest).map((n) => n.file));
  const prodNodes = [...graph.nodes.values()].filter((n) => !n.isTest);

  return {
    totalNodes: prodNodes.length,
    totalEdges: graph.edges.length,
    totalFiles: prodFiles.size,
    maxInDegree,
    maxOutDegree,
    mostCalledNode,
    mostCallingNode
  };
}

/**
 * Backward-compatible CallGraph analysis pipeline (upgraded to @gkucmierz/algorithms).
 */
export function analyzeGraph(graph, options = {}) {
  const cycles = detectCycles(graph);
  const deadCode = detectDeadCode(graph, options);
  const metrics = computeMetrics(graph);

  return {
    stats: metrics,
    cycles,
    deadCode
  };
}

/**
 * Full Code Lens v2 project quality analysis pipeline (Single Source of Truth for CLI, Vite API & Static Snapshot).
 * @param {string} targetDir - Absolute or relative directory path to analyze
 * @param {{ runCoverage?: boolean, includeGitChurn?: boolean, entryPatterns?: string[] }} options
 */
export function runProjectAnalysis(targetDir, options = {}) {
  const startMs = Date.now();
  const absTarget = path.resolve(targetDir);
  const files = scanDirectoryFiles(absTarget);
  const parsedFiles = files.map((filePath) => {
    const rel = toPosix(path.relative(absTarget, filePath));
    return parseFileSymbols(filePath, rel);
  });

  const { moduleGraph, callGraph } = buildDualGraphs(parsedFiles);
  const explicitEntryFiles = discoverPackageEntryFiles(absTarget);

  // Build production-only ModuleGraph adjacency map for accurate architectural DAG layering & cycles
  const prodFileIds = [...moduleGraph.nodes.values()].filter((n) => !n.isTest).map((n) => n.file);
  const prodFileSet = new Set(prodFileIds);
  const prodModuleAdj = new Map();
  for (const file of prodFileIds) {
    const deps = [...(moduleGraph.outgoing.get(file) || [])].filter((t) => prodFileSet.has(t));
    prodModuleAdj.set(file, deps);
  }

  // @gkucmierz/algorithms DAG analysis on Module Graph
  const moduleDag = computeTopologicalLayers(prodFileIds, prodModuleAdj);
  const moduleCycles = moduleDag.cycles.map((ring) => ({
    cycle: ring,
    length: Math.max(1, ring.length - 1),
    level: 'module'
  }));
  const moduleBlastRadius = computeTransitiveDependents(prodModuleAdj);

  // @gkucmierz/algorithms DAG analysis on Call Graph (production symbols)
  const prodCallAdj = new Map();
  for (const [id, node] of callGraph.nodes.entries()) {
    if (node.isTest) continue;
    const targets = new Set();
    for (const edge of callGraph.getOutgoing(id)) {
      const target = callGraph.getNode(edge.to);
      if (target && !target.isTest && edge.to !== id) targets.add(edge.to);
    }
    prodCallAdj.set(id, [...targets]);
  }
  const symbolCyclesRaw = detectDirectedCycles(prodCallAdj).cycles;
  const symbolCycles = symbolCyclesRaw.map((ring) => ({
    cycle: ring,
    length: Math.max(1, ring.length - 1),
    level: 'symbol'
  }));
  const symbolBlastRadius = computeTransitiveDependents(prodCallAdj);

  // Accurate dead code & orphan files
  const deadCode = detectDeadCode(callGraph, {
    entryPatterns: options.entryPatterns || DEFAULT_ENTRY_PATTERNS,
    explicitEntryFiles,
    moduleGraph
  });
  const deadNodeIds = new Set(deadCode.deadNodes.map((n) => n.id));

  // Coverage (optional V8 test run or existing lcov/istanbul artifacts)
  const testAbsPaths = parsedFiles.filter((pf) => pf.isTest).map((pf) => pf.fullPath);
  const coverage = collectCoverage(absTarget, {
    runTests: Boolean(options.runCoverage),
    testFiles: testAbsPaths
  });

  // Duplicates, Git Churn, Test Pairing & Hygiene
  const duplicates = detectDuplicateBlocks(parsedFiles);
  const gitChurn = options.includeGitChurn === false ? {} : collectGitChurn(absTarget);
  const testPairing = computeTestPairingMap(parsedFiles, moduleGraph);

  const hygieneIssues = [];
  for (const pf of parsedFiles) {
    if (pf.isTest) continue;
    for (const issue of pf.hygieneIssues || []) {
      hygieneIssues.push(issue);
    }
    const modNode = moduleGraph.nodes.get(pf.file);
    for (const broken of modNode?.brokenImports || []) {
      hygieneIssues.push({
        rule: 'broken-import',
        severity: 'error',
        file: pf.file,
        line: broken.line || 1,
        message: `Nierozwiązany import lokalny: "${broken.source}"`
      });
    }
  }
  hygieneIssues.sort((a, b) => {
    const rank = { error: 0, warn: 1, info: 2 };
    return (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || a.file.localeCompare(b.file) || a.line - b.line;
  });

  const fileMetrics = computeFileQualityTable({
    parsedFiles,
    moduleGraph,
    moduleLayers: moduleDag,
    moduleBlastRadius,
    coverage,
    gitChurn,
    deadNodeIds,
    testPairing
  });

  const health = computeHealthScore({
    moduleCycles,
    symbolCycles,
    fileMetrics,
    deadCode,
    duplicates,
    hygieneIssues,
    coverage,
    testPairing
  });

  // Attach blast radius & coverage line info to serialized CallGraph nodes (filter out test nodes for cleaner graph)
  const serializedCallGraph = {
    nodes: [...callGraph.nodes.values()]
      .filter((n) => !n.isTest)
      .map((n) => ({
        ...n,
        blastRadius: symbolBlastRadius[n.id]?.transitiveCount || 0,
        isDead: deadNodeIds.has(n.id)
      })),
    edges: callGraph.edges.filter((e) => {
      const s = callGraph.getNode(e.from);
      const t = callGraph.getNode(e.to);
      return s && t && !s.isTest && !t.isTest;
    }),
    stats: computeMetrics(callGraph)
  };

  // Production-only ModuleGraph enriched with layer, instability, blastRadius, coverage, hotspotScore
  const metricsByFile = new Map(fileMetrics.map((m) => [m.file, m]));
  const serializedModuleGraph = {
    nodes: prodFileIds.map((file) => {
      const modNode = moduleGraph.nodes.get(file);
      const fm = metricsByFile.get(file);
      return {
        ...modNode,
        ...(fm || {}),
        dependencies: moduleDag.nodeMetrics[file]?.dependencies || [],
        dependents: moduleDag.nodeMetrics[file]?.dependents || [],
        transitiveDependents: moduleBlastRadius[file]?.transitiveDependents || []
      };
    }),
    edges: moduleGraph.edges
      .filter((e) => prodFileSet.has(e.from) && prodFileSet.has(e.to))
      .map((e) => ({
        ...e,
        inCycle: Boolean(moduleDag.nodeMetrics[e.from]?.inCycle && moduleDag.nodeMetrics[e.to]?.inCycle)
      })),
    layers: moduleDag.layers,
    maxLayer: moduleDag.maxLayer,
    stats: {
      totalFiles: prodFileIds.length,
      totalDependencies: moduleGraph.edges.filter((e) => prodFileSet.has(e.from) && prodFileSet.has(e.to)).length,
      totalCodeLoc: fileMetrics.reduce((s, f) => s + f.codeLoc, 0),
      maxLayer: moduleDag.maxLayer
    }
  };

  const durationMs = Date.now() - startMs;

  return {
    meta: {
      projectName: path.basename(absTarget),
      durationMs,
      scannedAtMs: Date.now(),
      totalFilesScanned: files.length,
      prodFilesCount: prodFileIds.length,
      testFilesCount: testPairing.testFilesCount,
      entryFiles: [...explicitEntryFiles]
    },
    graph: serializedCallGraph,
    moduleGraph: serializedModuleGraph,
    analysis: {
      stats: {
        ...serializedCallGraph.stats,
        totalCodeLoc: serializedModuleGraph.stats.totalCodeLoc,
        avgCyclomatic: fileMetrics.length > 0
          ? Math.round((fileMetrics.reduce((s, f) => s + f.avgCyclomatic, 0) / fileMetrics.length) * 10) / 10
          : 1,
        maxCyclomatic: fileMetrics.reduce((m, f) => Math.max(m, f.maxCyclomatic), 1),
        maxNesting: fileMetrics.reduce((m, f) => Math.max(m, f.maxNesting), 0),
        moduleDependencies: serializedModuleGraph.stats.totalDependencies,
        maxLayer: moduleDag.maxLayer
      },
      health,
      cycles: [...moduleCycles, ...symbolCycles],
      moduleCycles,
      symbolCycles,
      deadCode,
      duplicates,
      hygieneIssues,
      coverage,
      testPairing: {
        testFilesCount: testPairing.testFilesCount,
        pairedSourceFiles: testPairing.pairedSourceFiles,
        totalSourceFiles: testPairing.totalSourceFiles,
        testPairingPct: testPairing.testPairingPct
      },
      fileMetrics,
      hotspots: fileMetrics.slice(0, 10)
    }
  };
}
