import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { is } from '@gkucmierz/utils';

const toPosix = (p) => String(p || '').split(path.sep).join('/');

/**
 * Detects copy-pasted / structurally duplicated blocks across production files
 * using a deterministic rolling-window hash over comment- & literal-normalized lines.
 * @param {object[]} parsedFiles
 * @param {{ minLines?: number, maxResults?: number }} options
 */
export function detectDuplicateBlocks(parsedFiles, { minLines = 6, maxResults = 40 } = {}) {
  const prodFiles = parsedFiles.filter((pf) => !pf.isTest && Array.isArray(pf.normalizedLines) && pf.normalizedLines.length >= minLines);
  const windowBuckets = new Map();

  for (const pf of prodFiles) {
    const lines = pf.normalizedLines;
    for (let i = 0; i <= lines.length - minLines; i++) {
      const signature = lines
        .slice(i, i + minLines)
        .map((l) => l.text)
        .join('\n');
      if (!windowBuckets.has(signature)) {
        windowBuckets.set(signature, []);
      }
      windowBuckets.get(signature).push({
        file: pf.file,
        idx: i,
        startLine: lines[i].line,
        endLine: lines[i + minLines - 1].line
      });
    }
  }

  // Group overlapping matches into deduplicated maximal blocks
  const seenPairs = new Map();
  const blocks = [];
  const duplicatedLineKeys = new Set();

  for (const [signature, occurrences] of windowBuckets.entries()) {
    if (occurrences.length < 2) continue;

    // Skip trivial self-overlaps within the same 6-line span
    const distinct = [];
    for (const occ of occurrences) {
      const overlapsExisting = distinct.some(
        (d) => d.file === occ.file && Math.abs(d.startLine - occ.startLine) < minLines
      );
      if (!overlapsExisting) distinct.push(occ);
    }
    if (distinct.length < 2) continue;

    const first = distinct[0];
    const second = distinct[1];
    const pairKey = `${first.file}::${second.file}`;
    const prev = seenPairs.get(pairKey);

    if (prev && Math.abs(first.idx - prev.lastIdxA) <= 2 && Math.abs(second.idx - prev.lastIdxB) <= 2) {
      // Extend contiguous duplicate block
      prev.endLineA = Math.max(prev.endLineA, first.endLine);
      prev.endLineB = Math.max(prev.endLineB, second.endLine);
      prev.matchedLines += 1;
      prev.lastIdxA = first.idx;
      prev.lastIdxB = second.idx;
    } else {
      const block = {
        fileA: first.file,
        startLineA: first.startLine,
        endLineA: first.endLine,
        fileB: second.file,
        startLineB: second.startLine,
        endLineB: second.endLine,
        occurrencesCount: distinct.length,
        matchedLines: minLines,
        preview: signature.split('\n').slice(0, 3).join(' | ').slice(0, 180),
        lastIdxA: first.idx,
        lastIdxB: second.idx
      };
      seenPairs.set(pairKey, block);
      blocks.push(block);
    }

    for (const occ of distinct) {
      for (let ln = occ.startLine; ln <= occ.endLine; ln++) {
        duplicatedLineKeys.add(`${occ.file}:${ln}`);
      }
    }
  }

  blocks.sort((a, b) => b.matchedLines - a.matchedLines || a.fileA.localeCompare(b.fileA));
  const cleanedBlocks = blocks.slice(0, maxResults).map(({ lastIdxA, lastIdxB, ...rest }) => rest);

  const totalCodeLoc = prodFiles.reduce((acc, pf) => acc + (pf.codeLoc || 0), 0);
  const duplicatedLines = duplicatedLineKeys.size;
  const duplicationPct = totalCodeLoc > 0
    ? Math.min(100, Math.round((duplicatedLines / totalCodeLoc) * 1000) / 10)
    : 0;

  return {
    blocks: cleanedBlocks,
    totalBlocks: blocks.length,
    duplicatedLines,
    duplicationPct
  };
}

/**
 * Collects per-file git commit churn counts over the last N days (gracefully returns {} outside git repos).
 */
export function collectGitChurn(scanRoot, { days = 90 } = {}) {
  const churn = {};
  try {
    const absScan = path.resolve(scanRoot);
    const gitTop = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: absScan,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 4000
    }).trim();
    if (!gitTop) return churn;

    const raw = execFileSync(
      'git',
      ['log', `--since=${days} days ago`, '--name-only', '--pretty=format:'],
      {
        cwd: absScan,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 6000
      }
    );

    const scanRelFromGit = toPosix(path.relative(gitTop, absScan)).replace(/\/$/, '');
    const prefix = scanRelFromGit ? `${scanRelFromGit}/` : '';

    for (const rawLine of raw.split(/\r?\n/)) {
      const line = toPosix(rawLine.trim());
      if (!line) continue;
      let rel = line;
      if (prefix) {
        if (!line.startsWith(prefix)) continue;
        rel = line.slice(prefix.length);
      }
      churn[rel] = (churn[rel] || 0) + 1;
    }
  } catch {
    // Non-git directory or git unavailable — return empty map gracefully
  }
  return churn;
}

/**
 * Infers whether a production source file has a paired test file in the repository
 * (either by direct import from a test file or matching basename `foo.test.*`).
 */
export function computeTestPairingMap(parsedFiles, moduleGraph) {
  const testFiles = parsedFiles.filter((pf) => pf.isTest);
  const testedByImport = new Set();

  for (const tf of testFiles) {
    const directDeps = moduleGraph.outgoing.get(tf.file) || new Set();
    for (const dep of directDeps) {
      testedByImport.add(dep);
    }
  }

  const testBasenames = new Set(
    testFiles.map((tf) =>
      path.posix.basename(tf.file)
        .replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/i, '')
        .toLowerCase()
    )
  );

  const paired = new Map();
  const prodFiles = parsedFiles.filter((pf) => !pf.isTest);
  let pairedCount = 0;

  for (const pf of prodFiles) {
    const base = path.posix.basename(pf.file, path.posix.extname(pf.file)).toLowerCase();
    const hasMatch = testedByImport.has(pf.file) || testBasenames.has(base);
    paired.set(pf.file, hasMatch);
    if (hasMatch) pairedCount += 1;
  }

  return {
    pairedByFile: paired,
    testFilesCount: testFiles.length,
    pairedSourceFiles: pairedCount,
    totalSourceFiles: prodFiles.length,
    testPairingPct: prodFiles.length > 0 ? Math.round((pairedCount / prodFiles.length) * 1000) / 10 : 0
  };
}

/**
 * Computes per-file architectural & quality table (Complexity, Coupling/Instability, Blast Radius, Coverage, Churn, CRAP & Hotspot Score).
 */
export function computeFileQualityTable({
  parsedFiles,
  moduleGraph,
  moduleLayers,
  moduleBlastRadius,
  coverage,
  gitChurn = {},
  deadNodeIds = new Set(),
  testPairing
}) {
  const prodFiles = parsedFiles.filter((pf) => !pf.isTest);
  const rows = [];

  for (const pf of prodFiles) {
    const file = pf.file;
    const layerMeta = moduleLayers.nodeMetrics?.[file] || { layer: 0, inDegree: 0, outDegree: 0, inCycle: false };
    const blastMeta = moduleBlastRadius?.[file] || { directCount: 0, transitiveCount: 0, transitiveDependents: [] };
    const modNode = moduleGraph.nodes.get(file);

    const afferent = layerMeta.inDegree || 0;
    const efferent = layerMeta.outDegree || 0;
    const instability = (afferent + efferent) > 0
      ? Math.round((efferent / (afferent + efferent)) * 100) / 100
      : 0;

    const cov = coverage?.byFile?.[file] || null;
    const linePct = cov && is(cov.linePct, 'number') ? cov.linePct : null;
    const hasMatchingTest = Boolean(testPairing?.pairedByFile?.get(file)) || (linePct !== null && linePct > 0);
    const churnCommits = gitChurn[file] || 0;
    const maxCyc = pf.complexity?.maxCyclomatic || 1;
    const avgCyc = pf.complexity?.avgCyclomatic || 1;
    const maxNesting = pf.complexity?.maxNesting || 0;

    const deadSymbols = pf.symbols.filter((s) => deadNodeIds.has(s.id)).length;
    const brokenImports = modNode?.brokenImports?.length || 0;
    const hygieneCount = (pf.hygieneIssues?.length || 0) + brokenImports;

    // Classical CRAP metric: CRAP(m) = comp^2 * (1 - cov)^3 + comp
    const uncoveredFrac = linePct !== null
      ? Math.max(0, Math.min(1, 1 - linePct / 100))
      : (hasMatchingTest ? 0.35 : 0.85);
    const crapScore = Math.round(((maxCyc * maxCyc) * Math.pow(uncoveredFrac, 3) + maxCyc) * 10) / 10;

    // Composite Hotspot Risk (0..100): blends complexity, uncovered risk, blast radius, cycle membership, size & churn
    const riskRaw =
      Math.min(35, maxCyc * 2.1) +
      Math.min(20, (pf.codeLoc / 450) * 18) +
      Math.min(18, blastMeta.transitiveCount * 3.5) +
      (layerMeta.inCycle ? 22 : 0) +
      Math.min(15, uncoveredFrac * 15) +
      Math.min(10, churnCommits * 1.5) +
      Math.min(10, maxNesting * 2);
    const hotspotScore = Math.min(100, Math.round(riskRaw));

    rows.push({
      file,
      name: path.posix.basename(file),
      isVue: Boolean(pf.isVue),
      loc: pf.loc || 0,
      codeLoc: pf.codeLoc || 0,
      symbolCount: pf.symbols.length,
      functionCount: pf.complexity?.functionCount || 0,
      maxCyclomatic: maxCyc,
      avgCyclomatic: avgCyc,
      totalCyclomatic: pf.complexity?.totalCyclomatic || 1,
      maxNesting,
      layer: layerMeta.layer || 0,
      inCycle: Boolean(layerMeta.inCycle),
      afferent,
      efferent,
      instability,
      directDependents: blastMeta.directCount || 0,
      blastRadius: blastMeta.transitiveCount || 0,
      coverageLinePct: linePct,
      coverageBranchPct: cov?.branchPct ?? null,
      coverageFuncPct: cov?.funcPct ?? null,
      uncoveredLines: cov?.uncoveredLines || [],
      hasMatchingTest,
      churnCommits,
      deadSymbols,
      hygieneCount,
      brokenImports,
      crapScore,
      hotspotScore
    });
  }

  rows.sort((a, b) => b.hotspotScore - a.hotspotScore || b.maxCyclomatic - a.maxCyclomatic || a.file.localeCompare(b.file));
  return rows;
}

/**
 * Computes transparent 0–100 Health Score with 6 pillar breakdowns and Grade (A+..F).
 */
export function computeHealthScore({
  moduleCycles = [],
  symbolCycles = [],
  fileMetrics = [],
  deadCode = { deadRatio: 0, deadNodes: [] },
  duplicates = { duplicationPct: 0 },
  hygieneIssues = [],
  coverage = { available: false, summary: null },
  testPairing = { testPairingPct: 0 }
}) {
  // 1. Acyclicity (25 pts)
  const cyclePenalty = moduleCycles.length * 10 + symbolCycles.length * 5;
  const acyclicityScore = Math.max(0, 25 - cyclePenalty);

  // 2. Complexity & Size (20 pts)
  const avgCyc = fileMetrics.length > 0
    ? fileMetrics.reduce((s, f) => s + f.avgCyclomatic, 0) / fileMetrics.length
    : 1;
  const godCount = fileMetrics.filter((f) => f.codeLoc > 750 || f.maxCyclomatic > 30 || f.maxNesting > 5).length;
  const complexityPenalty = Math.max(0, (avgCyc - 5) * 1.6) + godCount * 2.2;
  const complexityScore = Math.max(0, Math.round((20 - complexityPenalty) * 10) / 10);

  // 3. Dead Code Hygiene (15 pts)
  const deadRatio = Number(deadCode?.deadRatio) || 0;
  const deadCodeScore = Math.max(0, Math.round(15 * Math.max(0, 1 - deadRatio * 1.4) * 10) / 10);

  // 4. Test Coverage / Testability (20 pts)
  const coverageUsedPct = coverage?.available && is(coverage.summary?.linePct, 'number')
    ? coverage.summary.linePct
    : testPairing.testPairingPct;
  const coverageScore = Math.round(20 * (Math.min(100, Math.max(0, coverageUsedPct)) / 100) * 10) / 10;

  // 5. Duplication (10 pts)
  const dupPct = Number(duplicates?.duplicationPct) || 0;
  const duplicationScore = Math.max(0, Math.round((10 - dupPct * 0.6) * 10) / 10);

  // 6. Ecosystem Hygiene (10 pts — excludes complexity/size advisories already scored in Pillar 2)
  const pureHygiene = hygieneIssues.filter((i) => i.rule !== 'god-function' && i.rule !== 'god-file');
  const errorIssues = pureHygiene.filter((i) => i.severity === 'error').length;
  const warnIssues = pureHygiene.filter((i) => i.severity === 'warn').length;
  const hygieneScore = Math.max(0, Math.round((10 - errorIssues * 2.5 - warnIssues * 0.8) * 10) / 10);

  const total = Math.max(
    0,
    Math.min(
      100,
      Math.round(acyclicityScore + complexityScore + deadCodeScore + coverageScore + duplicationScore + hygieneScore)
    )
  );

  let grade = 'F';
  if (total >= 93) grade = 'A+';
  else if (total >= 86) grade = 'A';
  else if (total >= 78) grade = 'B+';
  else if (total >= 70) grade = 'B';
  else if (total >= 58) grade = 'C';
  else if (total >= 45) grade = 'D';

  return {
    score: total,
    grade,
    coverageMode: coverage?.available ? 'v8-measured' : 'test-pairing-estimate',
    pillars: [
      { id: 'acyclicity', label: 'Acykliczność (DAG)', score: acyclicityScore, max: 25, pct: Math.round((acyclicityScore / 25) * 100) },
      { id: 'complexity', label: 'Złożoność i Rozmiar', score: complexityScore, max: 20, pct: Math.round((complexityScore / 20) * 100) },
      { id: 'coverage', label: coverage?.available ? 'Pokrycie Testami (V8)' : 'Pokrycie (Pary testów)', score: coverageScore, max: 20, pct: Math.round((coverageScore / 20) * 100) },
      { id: 'deadCode', label: 'Czystość (Martwy kod)', score: deadCodeScore, max: 15, pct: Math.round((deadCodeScore / 15) * 100) },
      { id: 'duplication', label: 'Brak Duplikatów', score: duplicationScore, max: 10, pct: Math.round((duplicationScore / 10) * 100) },
      { id: 'hygiene', label: 'Higiena Ekosystemu', score: hygieneScore, max: 10, pct: Math.round((hygieneScore / 10) * 100) }
    ]
  };
}
