import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import fs from 'node:fs';
import { is } from '@gkucmierz/utils';
import { runProjectAnalysis } from './src/core/analyzer.js';

let localSealPlugin = null;
try {
  ({ localSealPlugin } = await import('@gkucmierz/local-seal/vite'));
} catch {
  const localVitePath = path.resolve(process.cwd(), '../local-seal/src/vite.js');
  if (fs.existsSync(localVitePath)) {
    ({ localSealPlugin } = await import(localVitePath));
  }
}

let dportPort = 42880;
try {
  const { getDeterministicPort } = await import('@gkucmierz/dport');
  if (is(getDeterministicPort, 'function')) {
    dportPort = getDeterministicPort('code-lens');
  }
} catch {
  // Use fallback port
}

const WORKSPACE_ROOT = path.resolve(process.cwd(), '..');
const CURRENT_PROJECT = path.basename(process.cwd());

const listWorkspaceProjects = () => {
  try {
    const entries = fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'TEMP-LLM-BUCKET')
      .filter((e) => fs.existsSync(path.join(WORKSPACE_ROOT, e.name, 'package.json')))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [CURRENT_PROJECT];
  }
};

const resolveScanTarget = (projectParam, pathParam) => {
  if (projectParam && /^[a-zA-Z0-9._-]+$/.test(projectParam)) {
    const candidate = path.resolve(WORKSPACE_ROOT, projectParam);
    if (candidate.startsWith(WORKSPACE_ROOT + path.sep) && fs.existsSync(candidate)) {
      return { absPath: candidate, displayLabel: projectParam };
    }
  }
  if (pathParam) {
    const resolved = path.isAbsolute(pathParam)
      ? path.resolve(pathParam)
      : path.resolve(WORKSPACE_ROOT, pathParam);
    if (fs.existsSync(resolved)) {
      return { absPath: resolved, displayLabel: path.basename(resolved) };
    }
  }
  return { absPath: process.cwd(), displayLabel: CURRENT_PROJECT };
};

export default defineConfig({
  resolve: {
    alias: fs.existsSync(path.resolve(process.cwd(), '../nano-ui/src/style.css'))
      ? { '@gkucmierz/nano-ui/style.css': path.resolve(process.cwd(), '../nano-ui/src/style.css') }
      : {}
  },
  server: {
    port: dportPort,
    strictPort: false
  },
  plugins: [
    vue(),
    ...(localSealPlugin ? [localSealPlugin({ protectDevServer: true, protectPaths: ['/api'] })] : []),
    {
      name: 'code-lens-api',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = new URL(req.url, 'http://localhost');

          if (url.pathname === '/api/status' && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({
              status: 'ok',
              defaultProject: CURRENT_PROJECT,
              projects: listWorkspaceProjects(),
              port: dportPort
            }));
          }

          if (url.pathname === '/api/scan' && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/json');
            const projectParam = url.searchParams.get('project') || '';
            const pathParam = url.searchParams.get('path') || '';
            const runCoverage = url.searchParams.get('coverage') === '1';

            const target = resolveScanTarget(projectParam, pathParam);
            if (!fs.existsSync(target.absPath)) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ error: `Directory not found: ${target.displayLabel}` }));
            }

            try {
              const report = runProjectAnalysis(target.absPath, {
                runCoverage,
                includeGitChurn: true
              });
              return res.end(JSON.stringify({
                project: target.displayLabel,
                mode: 'live-local',
                ...report
              }));
            } catch (err) {
              res.statusCode = 500;
              return res.end(JSON.stringify({ error: err.message }));
            }
          }

          if (url.pathname === '/api/file' && req.method === 'GET') {
            res.setHeader('Content-Type', 'application/json');
            const projectParam = url.searchParams.get('project') || '';
            const pathParam = url.searchParams.get('path') || '';
            const relFile = url.searchParams.get('file') || '';

            if (!relFile || relFile.includes('..') || path.isAbsolute(relFile)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: 'Invalid relative file path' }));
            }

            const target = resolveScanTarget(projectParam, pathParam);
            const absFile = path.resolve(target.absPath, relFile);
            if (!absFile.startsWith(target.absPath + path.sep) || !fs.existsSync(absFile)) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ error: 'File not found inside scanned project' }));
            }

            try {
              const stat = fs.statSync(absFile);
              if (stat.size > 400_000) {
                res.statusCode = 413;
                return res.end(JSON.stringify({ error: 'File exceeds 400 KB preview limit' }));
              }
              const content = fs.readFileSync(absFile, 'utf-8');
              return res.end(JSON.stringify({
                file: relFile,
                content,
                lines: content.split(/\r?\n/).length
              }));
            } catch (err) {
              res.statusCode = 500;
              return res.end(JSON.stringify({ error: err.message }));
            }
          }

          next();
        });
      }
    }
  ]
});
