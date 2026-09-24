import path from 'node:path';

/**
 * Directed Call Graph structure with symbol resolution and fast adjacency lookups
 */
export class CallGraph {
  constructor() {
    this.nodes = new Map(); // id -> { id, name, file, type, line, col, isExported }
    this.edges = [];        // [ { from, to, type, line } ]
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

  /**
   * Serializes graph into JSON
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
 * Builds a resolved CallGraph from parsed file metadata
 * @param {object[]} parsedFiles - List of parseFileSymbols results
 * @returns {CallGraph}
 */
export function buildCallGraph(parsedFiles) {
  const graph = new CallGraph();

  // 1. Register all declared symbols as nodes
  for (const pf of parsedFiles) {
    // Add module-level container node
    const moduleNodeId = pf.isVue ? `${pf.file}::[Component]` : `${pf.file}::[ModuleBody]`;
    graph.addNode({
      id: moduleNodeId,
      name: pf.isVue ? path.basename(pf.file, '.vue') : path.basename(pf.file),
      file: pf.file,
      type: pf.isVue ? 'component' : 'module',
      line: 1,
      col: 1,
      isExported: true
    });

    for (const sym of pf.symbols) {
      graph.addNode({
        ...sym,
        file: pf.file
      });
    }
  }

  // 2. Build fast lookup maps:
  // - localSymbolsMap: file -> Map(symbolName -> symbolId)
  // - exportedSymbolsMap: file -> Map(exportName -> symbolId)
  const localSymbols = new Map();
  const exportedSymbols = new Map();

  for (const pf of parsedFiles) {
    const locMap = new Map();
    for (const s of pf.symbols) {
      locMap.set(s.name, s.id);
    }
    localSymbols.set(pf.file, locMap);

    const expMap = new Map();
    for (const e of pf.exports) {
      const symId = locMap.get(e.localName) || `${pf.file}::${e.localName}`;
      expMap.set(e.name, symId);
    }
    exportedSymbols.set(pf.file, expMap);
  }

  // Helper to resolve an import path to one of our parsed file relative paths
  const resolveImportPath = (currentFile, importSource) => {
    if (!importSource.startsWith('.')) return null; // skip external npm packages for internal call graph

    const currentDir = path.dirname(currentFile);
    let resolved = path.normalize(path.join(currentDir, importSource));

    // Try extensions
    const candidates = [
      resolved,
      `${resolved}.js`,
      `${resolved}.mjs`,
      `${resolved}.vue`,
      path.join(resolved, 'index.js'),
      path.join(resolved, 'index.mjs')
    ];

    for (const cand of candidates) {
      if (localSymbols.has(cand)) return cand;
    }
    return null;
  };

  // 3. Resolve calls and connect edges
  for (const pf of parsedFiles) {
    const fileLocals = localSymbols.get(pf.file) || new Map();

    // Map imported specifiers: specifierName -> targetSymbolId
    const importResolution = new Map();
    for (const imp of pf.imports) {
      const targetFile = resolveImportPath(pf.file, imp.source);
      if (targetFile) {
        const targetExports = exportedSymbols.get(targetFile);
        if (targetExports) {
          const targetSymId = imp.isDefault
            ? (targetExports.get('default') || `${targetFile}::[Component]`)
            : targetExports.get(imp.imported || imp.specifier);

          if (targetSymId) {
            importResolution.set(imp.specifier, targetSymId);
          }
        }
      }
    }

    // Resolve template component usages in Vue files
    if (pf.isVue && pf.templateComponents.length > 0) {
      const callerId = `${pf.file}::[Component]`;
      for (const compName of pf.templateComponents) {
        // Find if compName was imported
        let targetId = importResolution.get(compName);
        if (!targetId) {
          // Check matching PascalCase / kebab-case
          for (const [spec, symId] of importResolution.entries()) {
            if (spec.toLowerCase().replace(/[-_]/g, '') === compName.toLowerCase().replace(/[-_]/g, '')) {
              targetId = symId;
              break;
            }
          }
        }

        if (targetId) {
          graph.addEdge({
            from: callerId,
            to: targetId,
            type: 'template',
            line: 1
          });
        }
      }
    }

    // Connect CallExpressions
    for (const call of pf.calls) {
      const callerId = call.caller;
      let calleeId = null;

      // 1. Check if callee is an imported function
      if (importResolution.has(call.callee)) {
        calleeId = importResolution.get(call.callee);
      }
      // 2. Check if callee is a local function in the same file
      else if (fileLocals.has(call.callee)) {
        calleeId = fileLocals.get(call.callee);
      }

      if (calleeId && callerId !== calleeId) {
        graph.addEdge({
          from: callerId,
          to: calleeId,
          type: 'call',
          line: call.line
        });
      }
    }
  }

  return graph;
}
