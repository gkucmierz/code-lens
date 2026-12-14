import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { is } from '@gkucmierz/utils';

const toPosix = (p) => String(p || '').split(path.sep).join('/');

const normalizeCoverageRelPath = (rawPath, scanRoot, projectRoot) => {
  if (!rawPath) return null;
  let cleaned = String(rawPath).trim();
  if (!cleaned) return null;

  if (path.isAbsolute(cleaned)) {
    const relFromScan = toPosix(path.relative(scanRoot, cleaned));
    if (!relFromScan.startsWith('..')) return relFromScan;
    const relFromProj = toPosix(path.relative(projectRoot, cleaned));
    if (!relFromProj.startsWith('..')) return relFromProj;
    return null;
  }

  cleaned = toPosix(cleaned).replace(/^\.\//, '');
  if (cleaned.startsWith('../') || cleaned === '..' || /(?:^|\/)node_modules\//.test(cleaned)) {
    return null;
  }
  if (scanRoot !== projectRoot) {
    const prefix = toPosix(path.relative(projectRoot, scanRoot)).replace(/\/$/, '') + '/';
    if (cleaned.startsWith(prefix)) {
      return cleaned.slice(prefix.length);
    }
  }
  return cleaned;
};

/**
 * Expands uncovered line specs like "12, 15-18, 42" into sorted line numbers (capped at 200 entries).
 */
export function parseUncoveredLinesSpec(spec) {
  const out = [];
  if (!spec || !is(spec, 'string')) return out;
  const parts = spec.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        for (let ln = start; ln <= end && out.length < 200; ln++) {
          out.push(ln);
        }
      }
    } else if (/^\d+$/.test(trimmed)) {
      if (out.length < 200) out.push(Number(trimmed));
    }
  }
  return out;
}

/**
 * Parses standard LCOV (`lcov.info`) coverage text into per-file and aggregate metrics.
 */
export function parseLcovContent(text, scanRoot = process.cwd(), projectRoot = scanRoot) {
  const byFile = {};
  if (!text || !is(text, 'string')) return { available: false, source: 'none', summary: null, byFile };

  let currentFile = null;
  let linesFound = 0;
  let linesHit = 0;
  let branchesFound = 0;
  let branchesHit = 0;
  let funcsFound = 0;
  let funcsHit = 0;
  let uncoveredLines = [];

  const flush = () => {
    if (!currentFile) return;
    const linePct = linesFound > 0 ? Math.round((linesHit / linesFound) * 1000) / 10 : 100;
    const branchPct = branchesFound > 0 ? Math.round((branchesHit / branchesFound) * 1000) / 10 : null;
    const funcPct = funcsFound > 0 ? Math.round((funcsHit / funcsFound) * 1000) / 10 : null;
    byFile[currentFile] = {
      linePct,
      branchPct,
      funcPct,
      linesCovered: linesHit,
      linesTotal: linesFound,
      uncoveredLines: uncoveredLines.slice(0, 200)
    };
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('SF:')) {
      currentFile = normalizeCoverageRelPath(line.slice(3), scanRoot, projectRoot);
      linesFound = 0;
      linesHit = 0;
      branchesFound = 0;
      branchesHit = 0;
      funcsFound = 0;
      funcsHit = 0;
      uncoveredLines = [];
    } else if (line.startsWith('DA:')) {
      const [lnStr, hitsStr] = line.slice(3).split(',');
      const ln = Number(lnStr);
      const hits = Number(hitsStr);
      if (Number.isFinite(ln)) {
        linesFound += 1;
        if (hits > 0) linesHit += 1;
        else uncoveredLines.push(ln);
      }
    } else if (line.startsWith('LF:')) {
      const v = Number(line.slice(3));
      if (v > linesFound) linesFound = v;
    } else if (line.startsWith('LH:')) {
      const v = Number(line.slice(3));
      if (v > linesHit) linesHit = v;
    } else if (line.startsWith('BRF:')) {
      branchesFound = Number(line.slice(4)) || 0;
    } else if (line.startsWith('BRH:')) {
      branchesHit = Number(line.slice(4)) || 0;
    } else if (line.startsWith('FNF:')) {
      funcsFound = Number(line.slice(4)) || 0;
    } else if (line.startsWith('FNH:')) {
      funcsHit = Number(line.slice(4)) || 0;
    } else if (line === 'end_of_record') {
      flush();
      currentFile = null;
    }
  }
  flush();

  return buildCoverageSummary(byFile, 'lcov');
}

/**
 * Parses Istanbul `coverage-summary.json` or `coverage-final.json`.
 */
export function parseIstanbulJson(jsonObj, scanRoot = process.cwd(), projectRoot = scanRoot) {
  const byFile = {};
  if (!jsonObj || !is(jsonObj, 'object')) return { available: false, source: 'none', summary: null, byFile };

  for (const [key, entry] of Object.entries(jsonObj)) {
    if (key === 'total' || !entry || !is(entry, 'object')) continue;
    const rel = normalizeCoverageRelPath(entry.path || key, scanRoot, projectRoot);
    if (!rel) continue;

    // coverage-summary.json format
    if (entry.lines && is(entry.lines.pct, 'number')) {
      byFile[rel] = {
        linePct: Math.round(entry.lines.pct * 10) / 10,
        branchPct: is(entry.branches?.pct, 'number') ? Math.round(entry.branches.pct * 10) / 10 : null,
        funcPct: is(entry.functions?.pct, 'number') ? Math.round(entry.functions.pct * 10) / 10 : null,
        linesCovered: Number(entry.lines.covered) || 0,
        linesTotal: Number(entry.lines.total) || 0,
        uncoveredLines: []
      };
      continue;
    }

    // coverage-final.json format (statementMap + s)
    if (entry.statementMap && entry.s) {
      const lineHits = new Map();
      for (const [stmtId, loc] of Object.entries(entry.statementMap)) {
        const ln = loc?.start?.line;
        if (!ln) continue;
        const hits = Number(entry.s[stmtId]) || 0;
        lineHits.set(ln, Math.max(lineHits.get(ln) || 0, hits));
      }
      const linesTotal = lineHits.size;
      let linesCovered = 0;
      const uncoveredLines = [];
      for (const [ln, hits] of [...lineHits.entries()].sort((a, b) => a[0] - b[0])) {
        if (hits > 0) linesCovered += 1;
        else uncoveredLines.push(ln);
      }
      const linePct = linesTotal > 0 ? Math.round((linesCovered / linesTotal) * 1000) / 10 : 100;
      byFile[rel] = {
        linePct,
        branchPct: null,
        funcPct: null,
        linesCovered,
        linesTotal,
        uncoveredLines: uncoveredLines.slice(0, 200)
      };
    }
  }

  return buildCoverageSummary(byFile, 'istanbul');
}

/**
 * Parses Node.js native `--experimental-test-coverage` text table output.
 * Handles tree-indented directory rows (e.g., `src/core`, `  parser.js | 82.40 | 71.20 | 90.00 | 12-18, 45`).
 */
export function parseNodeTestCoverageOutput(output, scanRoot = process.cwd(), projectRoot = scanRoot) {
  const byFile = {};
  if (!output || !is(output, 'string')) return { available: false, source: 'none', summary: null, byFile };

  const dirStack = []; // [{ indent, name }]
  let inTable = false;

  for (const rawLine of output.split(/\r?\n/)) {
    // Strip leading TAP comment prefix (`ℹ ` or `# `)
    const cleaned = rawLine.replace(/^\s*(?:ℹ|#)\s?/, '');
    if (!inTable) {
      if (/file\s*\|\s*line\s*%/i.test(cleaned)) {
        inTable = true;
      }
      continue;
    }

    if (/^end of coverage report/i.test(cleaned.trim())) break;
    if (/^[-\s|]+$/.test(cleaned.trim())) continue;
    if (/^all files\s*\|/i.test(cleaned.trim())) continue;

    const cols = cleaned.split('|');
    if (cols.length < 4) continue;

    const rawLabel = cols[0];
    const trimmedLabel = rawLabel.trim();
    if (!trimmedLabel) continue;

    const indent = rawLabel.length - rawLabel.trimStart().length;
    while (dirStack.length > 0 && dirStack[dirStack.length - 1].indent >= indent) {
      dirStack.pop();
    }

    const linePctStr = cols[1].trim();
    const branchPctStr = cols[2].trim();
    const funcPctStr = cols[3].trim();
    const uncoveredSpec = (cols[4] || '').trim();

    // Directory header rows in Node coverage table have blank numeric columns
    const isFileRow = /\.[cm]?[jt]sx?$|\.vue$/i.test(trimmedLabel) || /^\d/.test(linePctStr);
    if (!isFileRow) {
      dirStack.push({ indent, name: trimmedLabel.replace(/\/$/, '') });
      continue;
    }

    const joinedPath = [...dirStack.map((d) => d.name), trimmedLabel].join('/');
    const rel = normalizeCoverageRelPath(joinedPath, scanRoot, projectRoot);
    if (!rel) continue;

    const linePct = Number.parseFloat(linePctStr);
    const branchPct = Number.parseFloat(branchPctStr);
    const funcPct = Number.parseFloat(funcPctStr);
    const uncoveredLines = parseUncoveredLinesSpec(uncoveredSpec);

    if (Number.isFinite(linePct)) {
      byFile[rel] = {
        linePct: Math.round(linePct * 10) / 10,
        branchPct: Number.isFinite(branchPct) ? Math.round(branchPct * 10) / 10 : null,
        funcPct: Number.isFinite(funcPct) ? Math.round(funcPct * 10) / 10 : null,
        linesCovered: null,
        linesTotal: null,
        uncoveredLines
      };
    }
  }

  return buildCoverageSummary(byFile, 'node-v8');
}

function buildCoverageSummary(byFile, source) {
  const entries = Object.values(byFile);
  if (entries.length === 0) {
    return {
      available: false,
      source: 'none',
      summary: null,
      byFile: {}
    };
  }

  let totalLines = 0;
  let coveredLines = 0;
  let sumLinePct = 0;
  let sumBranchPct = 0;
  let branchCount = 0;
  let sumFuncPct = 0;
  let funcCount = 0;

  for (const e of entries) {
    if (is(e.linesTotal, 'number') && e.linesTotal > 0 && is(e.linesCovered, 'number')) {
      totalLines += e.linesTotal;
      coveredLines += e.linesCovered;
    }
    sumLinePct += e.linePct;
    if (is(e.branchPct, 'number')) {
      sumBranchPct += e.branchPct;
      branchCount += 1;
    }
    if (is(e.funcPct, 'number')) {
      sumFuncPct += e.funcPct;
      funcCount += 1;
    }
  }

  const linePct = totalLines > 0
    ? Math.round((coveredLines / totalLines) * 1000) / 10
    : Math.round((sumLinePct / entries.length) * 10) / 10;

  return {
    available: true,
    source,
    summary: {
      filesMeasured: entries.length,
      linePct,
      branchPct: branchCount > 0 ? Math.round((sumBranchPct / branchCount) * 10) / 10 : null,
      funcPct: funcCount > 0 ? Math.round((sumFuncPct / funcCount) * 10) / 10 : null,
      linesCovered: totalLines > 0 ? coveredLines : null,
      linesTotal: totalLines > 0 ? totalLines : null
    },
    byFile
  };
}

/**
 * Finds nearest project root containing package.json (checks scanRoot and up to 2 parents).
 */
export function findNearestProjectRoot(scanRoot) {
  let curr = path.resolve(scanRoot);
  for (let i = 0; i < 3; i++) {
    if (fs.existsSync(path.join(curr, 'package.json'))) return curr;
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return path.resolve(scanRoot);
}

/**
 * Discovers existing coverage files (`lcov.info`, `coverage-summary.json`, `coverage-final.json`)
 * or optionally runs native `node --test --experimental-test-coverage` against project unit tests.
 */
export function collectCoverage(scanRoot, { runTests = false, testFiles = [], timeoutMs = 25000 } = {}) {
  const absScan = path.resolve(scanRoot);
  const projectRoot = findNearestProjectRoot(absScan);

  if (runTests) {
    const candidateTests = testFiles.length > 0
      ? testFiles.filter((f) => fs.existsSync(f))
      : discoverNodeTestFiles(projectRoot);

    if (candidateTests.length > 0) {
      try {
        const output = execFileSync(
          process.execPath,
          ['--test', '--experimental-test-coverage', ...candidateTests],
          {
            cwd: projectRoot,
            encoding: 'utf-8',
            timeout: timeoutMs,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, NODE_ENV: 'test' }
          }
        );
        const parsed = parseNodeTestCoverageOutput(output, absScan, projectRoot);
        if (parsed.available) return parsed;
      } catch (err) {
        // Even if some tests fail, Node still prints the coverage table to stdout/stderr
        const combined = `${err.stdout || ''}\n${err.stderr || ''}`;
        const parsed = parseNodeTestCoverageOutput(combined, absScan, projectRoot);
        if (parsed.available) {
          parsed.testsHadFailures = true;
          return parsed;
        }
      }
    }
  }

  // Fallback: read existing coverage artifacts if present on disk
  const searchRoots = absScan === projectRoot ? [absScan] : [absScan, projectRoot];
  for (const root of searchRoots) {
    const lcovPath = path.join(root, 'coverage', 'lcov.info');
    if (fs.existsSync(lcovPath)) {
      const parsed = parseLcovContent(fs.readFileSync(lcovPath, 'utf-8'), absScan, projectRoot);
      if (parsed.available) return parsed;
    }
    const summaryPath = path.join(root, 'coverage', 'coverage-summary.json');
    if (fs.existsSync(summaryPath)) {
      try {
        const parsed = parseIstanbulJson(JSON.parse(fs.readFileSync(summaryPath, 'utf-8')), absScan, projectRoot);
        if (parsed.available) return parsed;
      } catch {}
    }
    const finalPath = path.join(root, 'coverage', 'coverage-final.json');
    if (fs.existsSync(finalPath)) {
      try {
        const parsed = parseIstanbulJson(JSON.parse(fs.readFileSync(finalPath, 'utf-8')), absScan, projectRoot);
        if (parsed.available) return parsed;
      } catch {}
    }
  }

  return {
    available: false,
    source: 'none',
    summary: null,
    byFile: {}
  };
}

function discoverNodeTestFiles(projectRoot) {
  const found = [];
  const candidates = [
    path.join(projectRoot, 'tests', 'unit'),
    path.join(projectRoot, 'tests'),
    path.join(projectRoot, 'test')
  ];

  const walkDir = (dir, depth = 0) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'e2e') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkDir(full, depth + 1);
      } else if (entry.isFile() && /\.test\.[cm]?js$/i.test(entry.name)) {
        found.push(full);
      }
    }
  };

  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      walkDir(dir, 0);
      if (found.length > 0) break;
    }
  }
  return found.slice(0, 60);
}
