import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import fs from 'node:fs';
import { scanDirectoryFiles, parseFileSymbols } from './src/core/parser.js';
import { buildCallGraph } from './src/core/graph.js';
import { analyzeGraph } from './src/core/analyzer.js';

let dportPort = 42880;
try {
  const { getDeterministicPort } = await import('@gkucmierz/dport');
  if (typeof getDeterministicPort === 'function') {
    dportPort = getDeterministicPort('code-lens');
  }
} catch {
  // Use fallback port
}

let defaultScanPath = process.cwd();

export default defineConfig({
  server: {
    port: dportPort,
    strictPort: false
  },
  plugins: [
    vue(),
    {
      name: 'code-lens-api',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = new URL(req.url, 'http://localhost');

          if (url.pathname === '/api/status' && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({
              status: 'ok',
              defaultScanPath,
              port: dportPort
            }));
          }

          if (url.pathname === '/api/scan' && req.method === 'GET') {
            const targetPath = url.searchParams.get('path') || defaultScanPath;
            res.setHeader('Content-Type', 'application/json');

            if (!fs.existsSync(targetPath)) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ error: `Directory not found: ${targetPath}` }));
            }

            try {
              const files = scanDirectoryFiles(targetPath);
              const parsed = files.map(f => {
                const rel = path.relative(targetPath, f);
                return parseFileSymbols(f, rel);
              });
              const graph = buildCallGraph(parsed);
              const analysis = analyzeGraph(graph);

              return res.end(JSON.stringify({
                path: targetPath,
                graph: graph.toJSON(),
                analysis
              }));
            } catch (err) {
              res.statusCode = 500;
              return res.end(JSON.stringify({ error: err.message, stack: err.stack }));
            }
          }

          next();
        });
      }
    }
  ]
});
