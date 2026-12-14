<script setup>
import { ref, computed } from 'vue';

const props = defineProps({
  moduleGraph: { type: Object, required: true },
  selectedFile: { type: String, default: '' }
});

const emit = defineEmits(['select-file']);

const zoom = ref(1);
const panX = ref(24);
const panY = ref(24);
const isPanning = ref(false);
const panOrigin = ref({ x: 0, y: 0, startX: 0, startY: 0 });
const filterText = ref('');

const NODE_W = 212;
const NODE_H = 66;
const COL_GAP = 86;
const ROW_GAP = 18;

const nodeById = computed(() => {
  const map = new Map();
  for (const n of props.moduleGraph?.nodes || []) {
    map.set(n.file || n.id, n);
  }
  return map;
});

const layout = computed(() => {
  const layers = props.moduleGraph?.layers || [];
  const q = filterText.value.trim().toLowerCase();
  const positioned = [];
  const posMap = new Map();

  let maxH = 260;
  layers.forEach((layer, colIdx) => {
    const x = colIdx * (NODE_W + COL_GAP);
    const matchingNodes = layer.nodes.filter((f) => !q || f.toLowerCase().includes(q));
    matchingNodes.forEach((file, rowIdx) => {
      const y = 36 + rowIdx * (NODE_H + ROW_GAP);
      const data = nodeById.value.get(file) || { file, name: file };
      const item = {
        id: file,
        x,
        y,
        cx: x + NODE_W / 2,
        cy: y + NODE_H / 2,
        layer: layer.level,
        data
      };
      positioned.push(item);
      posMap.set(file, item);
      if (y + NODE_H + 40 > maxH) maxH = y + NODE_H + 40;
    });
  });

  const width = Math.max(640, layers.length * (NODE_W + COL_GAP) + 80);

  const selectedNode = props.selectedFile ? nodeById.value.get(props.selectedFile) : null;
  const depSet = new Set(selectedNode?.dependencies || []);
  const blastSet = new Set(selectedNode?.transitiveDependents || []);

  const edges = [];
  for (const e of props.moduleGraph?.edges || []) {
    const src = posMap.get(e.from);
    const dst = posMap.get(e.to);
    if (!src || !dst) continue;

    // Direction: `from` depends on `to` (layer(from) >= layer(to))
    const goesLeft = dst.x < src.x;
    const x1 = goesLeft ? src.x : src.x + NODE_W;
    const y1 = src.cy;
    const x2 = goesLeft ? dst.x + NODE_W : dst.x;
    const y2 = dst.cy;
    const dx = Math.max(42, Math.abs(x2 - x1) * 0.45);
    const c1x = goesLeft ? x1 - dx : x1 + dx;
    const c2x = goesLeft ? x2 + dx : x2 - dx;
    const pathD = src.x === dst.x
      ? `M ${src.x + NODE_W} ${y1} C ${src.x + NODE_W + 48} ${y1}, ${dst.x + NODE_W + 48} ${y2}, ${dst.x + NODE_W} ${y2}`
      : `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;

    let role = 'normal';
    if (e.inCycle) role = 'cycle';
    else if (props.selectedFile) {
      if (e.from === props.selectedFile && depSet.has(e.to)) role = 'upstream';
      else if (e.to === props.selectedFile || (blastSet.has(e.from) && (blastSet.has(e.to) || e.to === props.selectedFile))) role = 'blast';
      else role = 'dim';
    }

    edges.push({
      key: `${e.from}->${e.to}`,
      d: pathD,
      role,
      kind: e.kind
    });
  }

  return {
    layers,
    nodes: positioned,
    edges,
    width,
    height: maxH,
    depSet,
    blastSet
  };
});

const nodeRoleClass = (file, data) => {
  if (file === props.selectedFile) return 'node-selected';
  if (data?.inCycle) return 'node-cycle';
  if (props.selectedFile) {
    if (layout.value.depSet.has(file)) return 'node-upstream';
    if (layout.value.blastSet.has(file)) return 'node-blast';
    return 'node-dim';
  }
  return '';
};

const adjustZoom = (delta) => {
  zoom.value = Math.max(0.45, Math.min(1.8, Math.round((zoom.value + delta) * 100) / 100));
};

const resetView = () => {
  zoom.value = 1;
  panX.value = 24;
  panY.value = 24;
};

const onPointerDown = (e) => {
  if (e.target.closest('.dag-node')) return;
  isPanning.value = true;
  panOrigin.value = { x: e.clientX, y: e.clientY, startX: panX.value, startY: panY.value };
};

const onPointerMove = (e) => {
  if (!isPanning.value) return;
  panX.value = panOrigin.value.startX + (e.clientX - panOrigin.value.x);
  panY.value = panOrigin.value.startY + (e.clientY - panOrigin.value.y);
};

const onPointerUp = () => {
  isPanning.value = false;
};

const onWheel = (e) => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    adjustZoom(e.deltaY < 0 ? 0.1 : -0.1);
  }
};
</script>

<template>
  <div class="dag-stage">
    <div class="dag-toolbar">
      <input
        v-model="filterText"
        type="text"
        class="nano-input dag-filter"
        placeholder="Filtruj pliki w grafie DAG..."
      />
      <div class="dag-legend">
        <span class="leg-item"><i class="dot dot-up" /> Zależności</span>
        <span class="leg-item"><i class="dot dot-blast" /> Blast Radius</span>
        <span class="leg-item"><i class="dot dot-cycle" /> Cykl</span>
      </div>
      <div class="dag-zoom-controls">
        <button type="button" class="dag-btn" @click="adjustZoom(-0.15)">−</button>
        <span class="zoom-pct font-mono">{{ Math.round(zoom * 100) }}%</span>
        <button type="button" class="dag-btn" @click="adjustZoom(0.15)">+</button>
        <button type="button" class="dag-btn" @click="resetView">Reset</button>
      </div>
    </div>

    <div
      class="dag-viewport"
      :class="{ 'is-panning': isPanning }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onPointerUp"
      @wheel="onWheel"
    >
      <svg class="dag-svg" :width="layout.width * zoom + 200" :height="layout.height * zoom + 160">
        <defs>
          <marker id="arrow-normal" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(148,163,184,0.55)" />
          </marker>
          <marker id="arrow-up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
          <marker id="arrow-blast" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
          </marker>
          <marker id="arrow-cycle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f87171" />
          </marker>
        </defs>

        <g :transform="`translate(${panX}, ${panY}) scale(${zoom})`">
          <!-- Column Layer Labels -->
          <g v-for="(layer, idx) in layout.layers" :key="'lbl-' + layer.level">
            <text
              :x="idx * (NODE_W + COL_GAP) + NODE_W / 2"
              y="18"
              text-anchor="middle"
              class="layer-col-label"
            >
              Warstwa L{{ layer.level }} ({{ layer.nodes.length }})
            </text>
          </g>

          <!-- Directed Import Edges -->
          <path
            v-for="edge in layout.edges"
            :key="edge.key"
            :d="edge.d"
            fill="none"
            class="dag-edge"
            :class="`edge-${edge.role}`"
            :marker-end="
              edge.role === 'cycle'
                ? 'url(#arrow-cycle)'
                : edge.role === 'upstream'
                  ? 'url(#arrow-up)'
                  : edge.role === 'blast'
                    ? 'url(#arrow-blast)'
                    : 'url(#arrow-normal)'
            "
          />

          <!-- Module Nodes -->
          <g
            v-for="node in layout.nodes"
            :key="node.id"
            class="dag-node"
            :class="nodeRoleClass(node.id, node.data)"
            :transform="`translate(${node.x}, ${node.y})`"
            @click.stop="emit('select-file', node.id)"
          >
            <rect :width="NODE_W" :height="NODE_H" rx="10" class="node-box" />
            <text x="12" y="24" class="node-title">
              {{ node.data.name.length > 22 ? node.data.name.slice(0, 21) + '…' : node.data.name }}
            </text>
            <text x="12" y="40" class="node-sub">
              {{ node.id.length > 28 ? '…' + node.id.slice(-27) : node.id }}
            </text>
            <text x="12" y="56" class="node-stats">
              LOC {{ node.data.codeLoc || 0 }} · C={{ node.data.maxCyclomatic || 1 }} · B={{ node.data.blastRadius || 0 }}
            </text>
            <rect
              v-if="node.data.coverageLinePct !== null && node.data.coverageLinePct !== undefined"
              :x="NODE_W - 46"
              y="10"
              width="36"
              height="16"
              rx="4"
              :class="node.data.coverageLinePct >= 70 ? 'cov-ok' : 'cov-warn'"
            />
            <text
              v-if="node.data.coverageLinePct !== null && node.data.coverageLinePct !== undefined"
              :x="NODE_W - 28"
              y="21"
              text-anchor="middle"
              class="cov-text"
            >
              {{ Math.round(node.data.coverageLinePct) }}%
            </text>
          </g>
        </g>
      </svg>
    </div>
  </div>
</template>

<style scoped>
.dag-stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--nano-bg-app, #060911);
}

.dag-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.14));
  background: var(--nano-bg-card, #0f1420);
  flex-wrap: wrap;
}

.dag-filter {
  width: 220px;
  height: 32px;
  font-size: 0.78rem;
}

.dag-legend {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 0.74rem;
  color: var(--nano-text-muted, #94a3b8);
}

.leg-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
}

.dot-up { background: #38bdf8; }
.dot-blast { background: #f59e0b; }
.dot-cycle { background: #f87171; }

.dag-zoom-controls {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.dag-btn {
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.22));
  background: transparent;
  color: inherit;
  font-size: 0.76rem;
  cursor: pointer;
}

.dag-btn:hover {
  border-color: var(--nano-state-active, #38bdf8);
}

.zoom-pct {
  font-size: 0.74rem;
  min-width: 42px;
  text-align: center;
}

.dag-viewport {
  flex: 1;
  overflow: auto;
  cursor: grab;
  user-select: none;
}

.dag-viewport.is-panning {
  cursor: grabbing;
}

.layer-col-label {
  fill: var(--nano-text-muted, #94a3b8);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.dag-edge {
  stroke: rgba(148, 163, 184, 0.34);
  stroke-width: 1.6;
}

.edge-upstream {
  stroke: #38bdf8;
  stroke-width: 2.4;
}

.edge-blast {
  stroke: #f59e0b;
  stroke-width: 2.4;
}

.edge-cycle {
  stroke: #f87171;
  stroke-width: 2.6;
  stroke-dasharray: 6 4;
}

.edge-dim {
  stroke: rgba(148, 163, 184, 0.1);
}

.dag-node {
  cursor: pointer;
}

.node-box {
  fill: var(--nano-bg-card, #111827);
  stroke: rgba(148, 163, 184, 0.28);
  stroke-width: 1.4;
}

.dag-node:hover .node-box {
  stroke: #38bdf8;
}

.node-selected .node-box {
  stroke: #38bdf8;
  stroke-width: 2.4;
  fill: rgba(56, 189, 248, 0.14);
}

.node-upstream .node-box {
  stroke: #38bdf8;
  stroke-width: 1.8;
}

.node-blast .node-box {
  stroke: #f59e0b;
  stroke-width: 1.8;
  fill: rgba(245, 158, 11, 0.08);
}

.node-cycle .node-box {
  stroke: #f87171;
  stroke-width: 2.2;
  fill: rgba(248, 113, 113, 0.14);
}

.node-dim {
  opacity: 0.32;
}

.node-title {
  fill: var(--nano-text-main, #f8fafc);
  font-size: 12px;
  font-weight: 700;
  font-family: 'JetBrains Mono', monospace;
}

.node-sub {
  fill: var(--nano-text-muted, #94a3b8);
  font-size: 10px;
  font-family: 'JetBrains Mono', monospace;
}

.node-stats {
  fill: var(--nano-text-secondary, #cbd5e1);
  font-size: 10px;
  font-family: 'JetBrains Mono', monospace;
}

.cov-ok { fill: rgba(74, 222, 128, 0.2); }
.cov-warn { fill: rgba(250, 204, 21, 0.2); }

.cov-text {
  fill: var(--nano-text-main, #f8fafc);
  font-size: 9.5px;
  font-weight: 700;
  font-family: 'JetBrains Mono', monospace;
}
</style>
