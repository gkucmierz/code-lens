/**
 * Analyzes CallGraph for cycles, dead code (unreachable symbols), and architectural metrics
 */

/**
 * Detects all directed cycles in the CallGraph using DFS with 3-state coloring
 * @param {CallGraph} graph
 * @returns {Array<{ cycle: string[], length: number }>}
 */
export function detectCycles(graph) {
  const WHITE = 0; // unvisited
  const GRAY = 1;  // visiting (currently in recursion stack)
  const BLACK = 2; // visited

  const state = new Map();
  const parent = new Map();
  const cycles = [];
  const visitedCycleSignatures = new Set();

  for (const nodeId of graph.nodes.keys()) {
    state.set(nodeId, WHITE);
  }

  function dfs(u, path) {
    state.set(u, GRAY);
    path.push(u);

    const edges = graph.getOutgoing(u);
    for (const edge of edges) {
      const v = edge.to;
      const vState = state.get(v);

      if (vState === GRAY) {
        // Cycle detected: extract subpath from v to u
        const cycleStartIndex = path.indexOf(v);
        if (cycleStartIndex !== -1) {
          const cyclePath = path.slice(cycleStartIndex);
          cyclePath.push(v); // close loop

          // Create normalized cycle signature to deduplicate rotated cycles (A->B->A is same as B->A->B)
          const baseNodes = cyclePath.slice(0, -1);
          const minNode = baseNodes.slice().sort()[0];
          const minIdx = baseNodes.indexOf(minNode);
          const normalized = [...baseNodes.slice(minIdx), ...baseNodes.slice(0, minIdx)].join(' -> ');

          if (!visitedCycleSignatures.has(normalized)) {
            visitedCycleSignatures.add(normalized);
            cycles.push({
              cycle: cyclePath,
              length: cyclePath.length - 1
            });
          }
        }
      } else if (vState === WHITE) {
        dfs(v, path);
      }
    }

    path.pop();
    state.set(u, BLACK);
  }

  for (const nodeId of graph.nodes.keys()) {
    if (state.get(nodeId) === WHITE) {
      dfs(nodeId, []);
    }
  }

  return cycles;
}

/**
 * Detects dead / unreachable code by performing Reachability Analysis from entry points
 * @param {CallGraph} graph
 * @param {string[]} entryPatterns - Filenames or patterns that represent entry points
 * @returns {{ deadNodes: object[], reachableCount: number, unreachableCount: number }}
 */
export function detectDeadCode(graph, entryPatterns = ['main.', 'index.', 'router.', 'routes.', 'App.vue', 'server.']) {
  const reachable = new Set();
  const queue = [];

  // 1. Identify root entry points
  for (const [id, node] of graph.nodes.entries()) {
    const isEntryFile = entryPatterns.some(pattern => node.file.includes(pattern));
    // If it's a module/component in an entry file, or marked as root
    if (isEntryFile && (node.type === 'module' || node.type === 'component')) {
      reachable.add(id);
      queue.push(id);
    }
  }

  // Fallback: If no entry points matched, use all nodes with in-degree == 0 as seeds
  if (queue.length === 0) {
    for (const [id, node] of graph.nodes.entries()) {
      if (graph.getIncoming(id).length === 0 && (node.isExported || node.type === 'component')) {
        reachable.add(id);
        queue.push(id);
      }
    }
  }

  // 2. BFS traversal from roots
  while (queue.length > 0) {
    const current = queue.shift();
    const outgoing = graph.getOutgoing(current);

    for (const edge of outgoing) {
      if (!reachable.has(edge.to)) {
        reachable.add(edge.to);
        queue.push(edge.to);
      }
    }
  }

  // 3. Collect unreachable nodes (excluding module containers themselves if they contain reachable items)
  const deadNodes = [];
  for (const [id, node] of graph.nodes.entries()) {
    if (!reachable.has(id)) {
      // Check in-degree
      const inDegree = graph.getIncoming(id).length;
      deadNodes.push({
        ...node,
        inDegree,
        outDegree: graph.getOutgoing(id).length,
        reason: inDegree === 0 ? 'Zero inbound references (never called)' : 'Isolated island (not reachable from application entry points)'
      });
    }
  }

  // Sort dead nodes by file and line
  deadNodes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  return {
    deadNodes,
    reachableCount: reachable.size,
    unreachableCount: deadNodes.length,
    deadRatio: graph.nodes.size > 0 ? (deadNodes.length / graph.nodes.size) : 0
  };
}

/**
 * Computes structural complexity metrics
 * @param {CallGraph} graph
 * @returns {object}
 */
export function computeMetrics(graph) {
  let maxInDegree = 0;
  let maxOutDegree = 0;
  let mostCalledNode = null;
  let mostCallingNode = null;

  for (const [id, node] of graph.nodes.entries()) {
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

  return {
    totalNodes: graph.nodes.size,
    totalEdges: graph.edges.length,
    totalFiles: graph.files.size,
    maxInDegree,
    maxOutDegree,
    mostCalledNode,
    mostCallingNode
  };
}

/**
 * Full analysis pipeline on a CallGraph
 * @param {CallGraph} graph
 * @param {object} options
 * @returns {object} Analysis report
 */
export function analyzeGraph(graph, options = {}) {
  const cycles = detectCycles(graph);
  const deadCode = detectDeadCode(graph, options.entryPatterns);
  const metrics = computeMetrics(graph);

  return {
    stats: metrics,
    cycles,
    deadCode
  };
}
