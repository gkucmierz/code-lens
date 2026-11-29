import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDirectoryFiles, parseFileSymbols } from '../src/core/parser.js';
import { buildCallGraph } from '../src/core/graph.js';
import { analyzeGraph } from '../src/core/analyzer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

const files = scanDirectoryFiles(ROOT);
const parsed = files.map((f) => {
  const rel = path.relative(ROOT, f).split(path.sep).join('/');
  const sym = parseFileSymbols(f, rel);
  delete sym.fullPath;
  return sym;
});

const graph = buildCallGraph(parsed);
const analysis = analyzeGraph(graph);

const payload = {
  path: './code-lens (static AST snapshot)',
  mode: 'static-showcase',
  graph: graph.toJSON(),
  analysis
};

const jsonStr = JSON.stringify(payload, null, 2);
if (/\/Users\//.test(jsonStr)) {
  throw new Error('Refusing to emit host path in public/self-graph.json');
}

fs.writeFileSync(path.join(PUBLIC_DIR, 'self-graph.json'), jsonStr + '\n');
console.log(`Generated public/self-graph.json (${payload.graph.nodes.length} nodes, ${payload.graph.edges.length} edges)`);
