import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProjectAnalysis } from '../src/core/analyzer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// Run self-analysis including V8 coverage if tests exist
const report = runProjectAnalysis(ROOT, {
  runCoverage: true,
  includeGitChurn: false
});

// Embed sanitized source files for the public showcase inspector (capped at 40 KB per file)
const sources = {};
for (const modNode of report.moduleGraph.nodes) {
  const absFile = path.join(ROOT, modNode.file);
  if (fs.existsSync(absFile)) {
    const stat = fs.statSync(absFile);
    if (stat.size <= 45_000) {
      const content = fs.readFileSync(absFile, 'utf-8');
      if (!/\/Users\//.test(content)) {
        sources[modNode.file] = content;
      }
    }
  }
}

const payload = {
  project: 'code-lens',
  path: './code-lens (static AST & V8 showcase)',
  mode: 'static-showcase',
  ...report,
  sources
};

const jsonStr = JSON.stringify(payload, null, 2);
if (/\/Users\//.test(jsonStr)) {
  throw new Error('Refusing to emit host path in public/self-graph.json');
}

fs.writeFileSync(path.join(PUBLIC_DIR, 'self-graph.json'), jsonStr + '\n');
console.log(
  `Generated public/self-graph.json (Health ${report.analysis.health.score}/100 [${report.analysis.health.grade}], ` +
  `${report.moduleGraph.nodes.length} files, ${report.graph.nodes.length} symbols, ` +
  `cycles: ${report.analysis.cycles.length}, dead: ${report.analysis.deadCode.deadNodes.length})`
);
