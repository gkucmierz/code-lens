import path from 'node:path';

/**
 * Directed Call Graph structure with symbol resolution and fast adjacency lookups.
 */
export class CallGraph {
  constructor() {
    this.nodes = new Map();    // id -> { id, name, file, type, line, endLine, col, loc, cyclomatic, maxNesting, isExported }
    this.edges = [];           // [ { from, to, type, line } ]
    this.edgeKeys = new Set(); // deduplicate identical (from, to, type, line) edges
    this.outgoing = new Map(); // id -> Set(edge)
    this.incoming = new Map(); // id -> Set(edge)
    this.files = new Set();
  }

  addNode(node) {
    if (!this.nodes.has(node.id)) {
      this.nodes.set(node.id, node);
      this.outgoing.set(node.id, new Set());
      this.incoming.set(node.id, new Set());
      if (node.file) this.files.add(node.file);
    }
  }

  addEdge(edge) {
    if (!this.nodes.has(edge.from) || !this.nodes.has(edge.to)) return;
    const dedupKey = `${edge.from}|${edge.to}|${edge.type}|${edge.line || 0}`;
    if (this.edgeKeys.has(dedupKey)) return;
    this.edgeKeys.add(dedupKey);

    this.edges.push(edge);
    this.outgoing.get(edge.from).add(edge);
    this.incoming.get(edge.to).add(edge);
  }

  getNode(id) {
    return this.nodes.get(id);
  }

  getOutgoing(id) {
    return Array.from(this.outgoing.get(id) || []);
  }

  getIncoming(id) {
    return Array.from(this.incoming.get(id) || []);
  }

  toAdjacencyMap() {
    const adj = new Map();
    for (const id of this.nodes.keys()) {
      const targets = new Set();
      for (const edge of this.outgoing.get(id) || []) {
        if (edge.to !== id) targets.add(edge.to);
      }
      adj.set(id, [...targets]);
    }
    return adj;
  }

  /**
   * Serializes graph into JSON.
   */
  toJSON() {
    return {
      nodes: Array.from(this.nodes.values()),
      edges: this.edges,
      stats: {
        totalNodes: this.nodes.size,
        totalEdges: this.edges.length,
        totalFiles: this.files.size
      }
    };
  }
}

/**
 * Directed File/Module Import Graph (Level 1 architecture graph).
 */
export class ModuleGraph {
  constructor() {
    this.nodes = new Map(); // file -> { id, file, name, isVue, isTest, loc, codeLoc, complexity, externalImports, brokenImports }
    this.edges = [];        // [ { from, to, kind, specifiers, line } ]
    this.edgeMap = new Map(); // 'from|to' -> merged edge
    this.outgoing = new Map(); // file -> Set(targetFile)
    this.incoming = new Map(); // file -> Set(sourceFile)
  }

  addFile(meta) {
    if (!this.nodes.has(meta.file)) {
      this.nodes.set(meta.file, {
        id: meta.file,
        file: meta.file,
        name: path.basename(meta.file),
        isVue: Boolean(meta.isVue),
        isTest: Boolean(meta.isTest),
        loc: meta.loc || 0,
        codeLoc: meta.codeLoc || 0,
        symbolCount: Array.isArray(meta.symbols) ? meta.symbols.length : 0,
        complexity: meta.complexity || { totalCyclomatic: 1, maxCyclomatic: 1, avgCyclomatic: 1, maxNesting: 0, functionCount: 0 },
        externalImports: [],
        brokenImports: []
      });
      this.outgoing.set(meta.file, new Set());
      this.incoming.set(meta.file, new Set());
    }
  }

  addDependency(fromFile, toFile, { kind = 'static', specifier = null, line = 1 } = {}) {
    if (!this.nodes.has(fromFile) || !this.nodes.has(toFile) || fromFile === toFile) return;

    this.outgoing.get(fromFile).add(toFile);
    this.incoming.get(toFile).add(fromFile);

    const key = `${fromFile}|${toFile}`;
    if (this.edgeMap.has(key)) {
      const existing = this.edgeMap.get(key);
      if (specifier && !existing.specifiers.includes(specifier)) {
        existing.specifiers.push(specifier);
      }
      if (kind === 'static') existing.kind = 'static';
      return;
    }

    const edge = {
      from: fromFile,
      to: toFile,
      kind,
      specifiers: specifier ? [specifier] : [],
      line
    };
    this.edgeMap.set(key, edge);
    this.edges.push(edge);
  }

  toAdjacencyMap() {
    const adj = new Map();
    for (const file of this.nodes.keys()) {
      adj.set(file, [...(this.outgoing.get(file) || [])]);
    }
    return adj;
  }

  toJSON() {
    return {
      nodes: Array.from(this.nodes.values()),
      edges: this.edges,
      stats: {
        totalFiles: this.nodes.size,
        totalDependencies: this.edges.length
      }
    };
  }
}

/**
 * Resolves a relative POSIX import specifier against known parsed files.
 */
function createImportResolver(knownFilesSet) {
  return (currentFile, importSource) => {
    if (!importSource) return { type: 'external', target: null };
    if (!importSource.startsWith('.') && !importSource.startsWith('/')) {
      return { type: 'external', target: importSource };
    }

    // Strip query strings / hashes (e.g. ./foo.js?raw)
    const cleanSource = importSource.split(/[?#]/)[0];
    const currentDir = path.posix.dirname(currentFile);
    const resolved = path.posix.normalize(
      cleanSource.startsWith('/') ? cleanSource.slice(1) : path.posix.join(currentDir, cleanSource)
    );

    const candidates = [
      resolved,
      `${resolved}.js`,
      `${resolved}.mjs`,
      `${resolved}.cjs`,
      `${resolved}.vue`,
      path.posix.join(resolved, 'index.js'),
      path.posix.join(resolved, 'index.mjs'),
      path.posix.join(resolved, 'index.cjs')
    ];

    for (const cand of candidates) {
      if (knownFilesSet.has(cand)) {
        return { type: 'internal', target: cand };
      }
    }

    // Asset imports (.css, .json, .svg, .png, .sql) are non-code local assets, not broken code imports
    if (/\.(?:css|scss|less|json|svg|png|jpe?g|webp|gif|woff2?|sql|md|txt|wasm|nsd)$/i.test(cleanSource)) {
      return { type: 'asset', target: resolved };
    }

    return { type: 'unresolved', target: resolved };
  };
}

/**
 * Builds BOTH the Level-1 ModuleGraph (file imports/re-exports/dynamic imports)
 * AND the Level-2 CallGraph (symbol-to-symbol calls, constructors, callbacks, Vue template bindings).
 * @param {object[]} parsedFiles - List of parseFileSymbols results
 * @returns {{ moduleGraph: ModuleGraph, callGraph: CallGraph }}
 */
export function buildDualGraphs(parsedFiles) {
  const moduleGraph = new ModuleGraph();
  const callGraph = new CallGraph();

  // Separate production source files from test files for accurate architecture graphs,
  // while keeping test -> source references tracked separately for test coverage/pairing!
  const knownFiles = new Set(parsedFiles.map((pf) => pf.file));
  const resolveImport = createImportResolver(knownFiles);

  // 1. Register all files & symbols
  for (const pf of parsedFiles) {
    moduleGraph.addFile(pf);

    const moduleNodeId = pf.isVue ? `${pf.file}::[Component]` : `${pf.file}::[ModuleBody]`;
    callGraph.addNode({
      id: moduleNodeId,
      name: pf.isVue ? path.posix.basename(pf.file, '.vue') : path.posix.basename(pf.file),
      file: pf.file,
      type: pf.isVue ? 'component' : 'module',
      line: 1,
      endLine: pf.loc || 1,
      col: 1,
      loc: pf.codeLoc || 0,
      cyclomatic: pf.complexity?.maxCyclomatic || 1,
      maxNesting: pf.complexity?.maxNesting || 0,
      isTest: Boolean(pf.isTest),
      isExported: true
    });

    for (const sym of pf.symbols) {
      callGraph.addNode({
        ...sym,
        file: pf.file,
        isTest: Boolean(pf.isTest)
      });
    }
  }

  // 2. Build local & exported symbol lookup maps (including barrel re-exports!)
  const localSymbols = new Map();     // file -> Map(name -> symId)
  const methodByShortName = new Map(); // file -> Map(shortName -> symId[])
  const exportedSymbols = new Map();  // file -> Map(exportName -> symId)

  for (const pf of parsedFiles) {
    const locMap = new Map();
    const methMap = new Map();
    for (const s of pf.symbols) {
      locMap.set(s.name, s.id);
      if (s.type === 'method' && s.shortName) {
        if (!methMap.has(s.shortName)) methMap.set(s.shortName, []);
        methMap.get(s.shortName).push(s.id);
      }
    }
    localSymbols.set(pf.file, locMap);
    methodByShortName.set(pf.file, methMap);

    const expMap = new Map();
    for (const e of pf.exports) {
      if (e.isReexport) continue;
      const symId = locMap.get(e.localName) || `${pf.file}::${e.localName}`;
      expMap.set(e.name, symId);
    }
    if (pf.isVue && !expMap.has('default')) {
      expMap.set('default', `${pf.file}::[Component]`);
    }
    exportedSymbols.set(pf.file, expMap);
  }

  // Resolve barrel re-exports iteratively (up to 4 hops to handle multi-level index.js barrels)
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const pf of parsedFiles) {
      const expMap = exportedSymbols.get(pf.file);
      for (const e of pf.exports) {
        if (!e.isReexport || !e.source) continue;
        const resolved = resolveImport(pf.file, e.source);
        if (resolved.type !== 'internal') continue;
        const targetExports = exportedSymbols.get(resolved.target);
        if (!targetExports) continue;

        if (e.isExportAll) {
          for (const [tName, tSymId] of targetExports.entries()) {
            if (tName !== 'default' && !expMap.has(tName)) {
              expMap.set(tName, tSymId);
              changed = true;
            }
          }
        } else {
          const targetSymId = targetExports.get(e.localName);
          if (targetSymId && !expMap.has(e.name)) {
            expMap.set(e.name, targetSymId);
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  // 3. Populate ModuleGraph edges + CallGraph cross-file and intra-file edges
  for (const pf of parsedFiles) {
    const fileNode = moduleGraph.nodes.get(pf.file);
    const fileLocals = localSymbols.get(pf.file) || new Map();
    const fileMethods = methodByShortName.get(pf.file) || new Map();
    const externalSet = new Set();
    const brokenList = [];

    // Map imported specifiers -> targetSymbolId, plus namespace aliases -> targetFile
    const importResolution = new Map();
    const namespaceImports = new Map();

    for (const imp of pf.imports) {
      const resolved = resolveImport(pf.file, imp.source);
      if (resolved.type === 'external') {
        externalSet.add(imp.source);
        continue;
      }
      if (resolved.type === 'unresolved') {
        brokenList.push({ source: imp.source, line: imp.line || 1 });
        continue;
      }
      if (resolved.type !== 'internal') continue;

      const targetFile = resolved.target;
      const kind = imp.isDynamic ? 'dynamic' : (imp.isSideEffect ? 'side-effect' : 'static');
      moduleGraph.addDependency(pf.file, targetFile, {
        kind,
        specifier: imp.specifier || imp.imported || null,
        line: imp.line || 1
      });

      // Add module-level import link in CallGraph so entry modules reach side-effect / dynamic imported modules
      const fromContainer = pf.isVue ? `${pf.file}::[Component]` : `${pf.file}::[ModuleBody]`;
      const targetContainer = targetFile.endsWith('.vue')
        ? `${targetFile}::[Component]`
        : `${targetFile}::[ModuleBody]`;

      if (imp.isSideEffect || imp.isDynamic) {
        callGraph.addEdge({ from: fromContainer, to: targetContainer, type: kind, line: imp.line || 1 });
      }

      if (imp.isNamespace && imp.specifier) {
        namespaceImports.set(imp.specifier, targetFile);
        continue;
      }

      const targetExports = exportedSymbols.get(targetFile);
      if (targetExports && imp.specifier) {
        const targetSymId = imp.isDefault
          ? (targetExports.get('default') || targetContainer)
          : targetExports.get(imp.imported || imp.specifier);

        if (targetSymId) {
          importResolution.set(imp.specifier, targetSymId);
        }
      }
    }

    // Also add re-export dependencies to ModuleGraph
    for (const exp of pf.exports) {
      if (!exp.isReexport || !exp.source) continue;
      const resolved = resolveImport(pf.file, exp.source);
      if (resolved.type === 'internal') {
        moduleGraph.addDependency(pf.file, resolved.target, {
          kind: 'reexport',
          specifier: exp.name,
          line: exp.line || 1
        });
      } else if (resolved.type === 'external') {
        externalSet.add(exp.source);
      } else if (resolved.type === 'unresolved') {
        brokenList.push({ source: exp.source, line: exp.line || 1 });
      }
    }

    if (fileNode) {
      fileNode.externalImports = [...externalSet].sort((a, b) => a.localeCompare(b));
      fileNode.brokenImports = brokenList;
    }

    // Resolve Vue template component tags AND template expression/event identifiers
    if (pf.isVue) {
      const callerId = `${pf.file}::[Component]`;
      for (const compName of pf.templateComponents || []) {
        let targetId = importResolution.get(compName);
        if (!targetId) {
          const normComp = compName.toLowerCase().replace(/[-_]/g, '');
          for (const [spec, symId] of importResolution.entries()) {
            if (spec.toLowerCase().replace(/[-_]/g, '') === normComp) {
              targetId = symId;
              break;
            }
          }
        }
        if (targetId && callerId !== targetId) {
          callGraph.addEdge({ from: callerId, to: targetId, type: 'template', line: 1 });
        }
      }

      for (const ident of pf.templateIdentifiers || []) {
        const targetId = importResolution.get(ident) || fileLocals.get(ident);
        if (targetId && callerId !== targetId) {
          callGraph.addEdge({ from: callerId, to: targetId, type: 'template-ref', line: 1 });
        }
      }
    }

    // Build method lookup across directly imported internal modules AND barrel-resolved target files
    const importedMethodLookup = new Map();
    const candidateDepFiles = new Set(moduleGraph.outgoing.get(pf.file) || []);
    for (const symId of importResolution.values()) {
      const targetFile = String(symId).split('::')[0];
      if (targetFile) candidateDepFiles.add(targetFile);
    }
    for (const depFile of candidateDepFiles) {
      const depMethods = methodByShortName.get(depFile);
      if (!depMethods) continue;
      for (const [shortName, ids] of depMethods.entries()) {
        if (!importedMethodLookup.has(shortName)) importedMethodLookup.set(shortName, ids[0]);
      }
    }

    // Connect CallExpressions, NewExpressions, and Value/Callback References
    for (const call of pf.calls) {
      const callerId = call.caller;
      let calleeId = null;

      if (importResolution.has(call.callee)) {
        calleeId = importResolution.get(call.callee);
      } else if (fileLocals.has(call.callee)) {
        calleeId = fileLocals.get(call.callee);
      } else if (call.callee.includes('.')) {
        const [objName, propName] = call.callee.split('.');
        if (namespaceImports.has(objName)) {
          const nsTargetFile = namespaceImports.get(objName);
          const nsExports = exportedSymbols.get(nsTargetFile);
          if (nsExports && nsExports.has(propName)) {
            calleeId = nsExports.get(propName);
          }
        } else if (objName === 'this' && fileMethods.has(propName)) {
          calleeId = fileMethods.get(propName)[0];
        } else if (fileMethods.has(propName)) {
          calleeId = fileMethods.get(propName)[0];
        } else if (importedMethodLookup.has(propName)) {
          calleeId = importedMethodLookup.get(propName);
        }
      }

      if (calleeId && callerId !== calleeId) {
        callGraph.addEdge({
          from: callerId,
          to: calleeId,
          type: call.kind || 'call',
          line: call.line
        });
      }
    }
  }

  return { moduleGraph, callGraph };
}

/**
 * Backward-compatible wrapper returning only CallGraph.
 * @param {object[]} parsedFiles
 * @returns {CallGraph}
 */
export function buildCallGraph(parsedFiles) {
  return buildDualGraphs(parsedFiles).callGraph;
}
