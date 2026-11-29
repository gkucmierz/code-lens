<script setup>
import { ref, computed, onMounted } from 'vue';
import { sealFetch } from '@gkucmierz/local-seal/client';

const scanPath = ref('');
const isLoading = ref(false);
const errorMsg = ref('');
const activeTab = ref('graph'); // 'graph' | 'deadCode' | 'cycles' | 'metrics'

const graphData = ref({ nodes: [], edges: [], stats: {} });
const analysisData = ref({ stats: {}, cycles: [], deadCode: { deadNodes: [], deadRatio: 0 } });
const selectedNode = ref(null);
const searchQuery = ref('');
const filterType = ref('all'); // 'all' | 'function' | 'component' | 'class'

// Fetch status and trigger initial scan (falls back to static /self-graph.json on public Nginx showcase)
const loadStaticSnapshot = async () => {
  const snapRes = await fetch('/self-graph.json', { headers: { Accept: 'application/json' } });
  if (!snapRes.ok) throw new Error(`HTTP ${snapRes.status}`);
  const snap = await snapRes.json();
  scanPath.value = snap.path || './src';
  graphData.value = snap.graph || { nodes: [], edges: [], stats: {} };
  analysisData.value = snap.analysis || { stats: {}, cycles: [], deadCode: { deadNodes: [], deadRatio: 0 } };
  errorMsg.value = '';
};

const init = async () => {
  try {
    const res = await sealFetch('/api/status');
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      await loadStaticSnapshot();
      return;
    }
    const data = await res.json();
    if (data.defaultScanPath) {
      scanPath.value = data.defaultScanPath;
      await runScan();
    }
  } catch (err) {
    try {
      await loadStaticSnapshot();
    } catch {
      errorMsg.value = 'Nie udało się połączyć z API Code Lens: ' + err.message;
    }
  }
};

const runScan = async () => {
  if (!scanPath.value) return;
  isLoading.value = true;
  errorMsg.value = '';
  selectedNode.value = null;

  try {
    const res = await sealFetch(`/api/scan?path=${encodeURIComponent(scanPath.value)}`);
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const data = await res.json();
    graphData.value = data.graph;
    analysisData.value = data.analysis;
  } catch (err) {
    errorMsg.value = 'Błąd analizy: ' + err.message;
  } finally {
    isLoading.value = false;
  }
};

// Filtered nodes
const filteredNodes = computed(() => {
  const q = searchQuery.value.toLowerCase().trim();
  const ft = filterType.value;

  return graphData.value.nodes.filter(node => {
    if (ft !== 'all' && node.type !== ft) return false;
    if (!q) return true;
    return (
      (node.name && node.name.toLowerCase().includes(q)) ||
      (node.file && node.file.toLowerCase().includes(q))
    );
  });
});

// Selected node incoming and outgoing edges
const selectedInEdges = computed(() => {
  if (!selectedNode.value) return [];
  return graphData.value.edges.filter(e => e.to === selectedNode.value.id);
});

const selectedOutEdges = computed(() => {
  if (!selectedNode.value) return [];
  return graphData.value.edges.filter(e => e.from === selectedNode.value.id);
});

const selectNode = (node) => {
  selectedNode.value = node;
};

const clearSelection = () => {
  selectedNode.value = null;
};

onMounted(init);
</script>

<template>
  <div class="code-lens-app">
    <!-- Header Bar -->
    <header class="app-header">
      <div class="brand">
        <div class="brand-logo">🔍</div>
        <div class="brand-title">
          <span class="brand-name">Code Lens</span>
          <span class="nano-badge nano-badge-info">AST & Call Graph</span>
        </div>
      </div>

      <!-- Path Scanner Input -->
      <div class="nano-input-group scan-bar">
        <input
          v-model="scanPath"
          type="text"
          class="nano-input font-mono"
          placeholder="Ścieżka do skanowania (np. ./src lub /sciezka/do/projektu)"
          @keyup.enter="runScan"
        />
        <button
          class="nano-btn nano-btn-primary"
          :disabled="isLoading"
          @click="runScan"
        >
          {{ isLoading ? 'Analizowanie...' : 'Skanuj' }}
        </button>
      </div>

      <!-- Docked Navigation Tabs (Rule 5: Docked Segmented Tabs) -->
      <nav class="nano-tabs">
        <button
          class="nano-tab"
          :class="{ 'is-active': activeTab === 'graph' }"
          @click="activeTab = 'graph'"
        >
          Graf Wywołań
          <span class="nano-badge">{{ graphData.nodes.length }}</span>
        </button>
        <button
          class="nano-tab"
          :class="{ 'is-active': activeTab === 'deadCode' }"
          @click="activeTab = 'deadCode'"
        >
          Martwy Kod
          <span class="nano-badge nano-badge-warn">{{ analysisData.deadCode?.deadNodes?.length || 0 }}</span>
        </button>
        <button
          class="nano-tab"
          :class="{ 'is-active': activeTab === 'cycles' }"
          @click="activeTab = 'cycles'"
        >
          Cykle
          <span class="nano-badge" :class="analysisData.cycles?.length > 0 ? 'nano-badge-danger' : 'nano-badge-ok'">
            {{ analysisData.cycles?.length || 0 }}
          </span>
        </button>
        <button
          class="nano-tab"
          :class="{ 'is-active': activeTab === 'metrics' }"
          @click="activeTab = 'metrics'"
        >
          Metryki
        </button>
      </nav>
    </header>

    <!-- Error Banner -->
    <div v-if="errorMsg" class="nano-alert nano-alert-danger">
      ⚠️ {{ errorMsg }}
    </div>

    <!-- Main Workspace Area -->
    <main class="main-content">
      <!-- 1. GRAPH VIEW -->
      <div v-if="activeTab === 'graph'" class="view-panel graph-view">
        <!-- Sidebar: Symbols List -->
        <aside class="symbols-sidebar">
          <div class="sidebar-header">
            <input
              v-model="searchQuery"
              type="text"
              class="nano-input"
              placeholder="Szukaj symbolu lub pliku..."
            />
            <div class="filter-pills">
              <button
                class="nano-btn nano-btn-sm"
                :class="filterType === 'all' ? 'nano-btn-active' : 'nano-btn-ghost'"
                @click="filterType = 'all'"
              >
                Wszystkie
              </button>
              <button
                class="nano-btn nano-btn-sm"
                :class="filterType === 'function' ? 'nano-btn-active' : 'nano-btn-ghost'"
                @click="filterType = 'function'"
              >
                Funkcje
              </button>
              <button
                class="nano-btn nano-btn-sm"
                :class="filterType === 'component' ? 'nano-btn-active' : 'nano-btn-ghost'"
                @click="filterType = 'component'"
              >
                Komponenty
              </button>
            </div>
          </div>

          <div class="symbols-list nano-scrollbar">
            <div
              v-for="node in filteredNodes"
              :key="node.id"
              class="symbol-row"
              :class="{ 'is-selected': selectedNode?.id === node.id }"
              @click="selectNode(node)"
            >
              <span class="nano-badge" :class="'badge-' + node.type">{{ node.type }}</span>
              <div class="symbol-info">
                <div class="symbol-name">{{ node.name }}</div>
                <div class="symbol-file">{{ node.file }}:{{ node.line }}</div>
              </div>
            </div>
            <div v-if="filteredNodes.length === 0" class="empty-list">
              Brak pasujących symboli
            </div>
          </div>
        </aside>

        <!-- Center: Interactive Call Explorer -->
        <section class="graph-canvas-container nano-scrollbar">
          <div v-if="selectedNode" class="nano-card node-detail-panel">
            <div class="nano-card-header">
              <div class="detail-title">
                <span class="nano-badge" :class="'badge-' + selectedNode.type">{{ selectedNode.type }}</span>
                <h2>{{ selectedNode.name }}</h2>
              </div>
              <button class="nano-btn nano-btn-sm nano-btn-ghost" @click="clearSelection">✕</button>
            </div>
            <div class="nano-card-body">
              <div class="detail-path font-mono">{{ selectedNode.file }}:{{ selectedNode.line }}</div>

              <!-- Call Tree Inspector -->
              <div class="call-tree-grid">
                <!-- Inbound: Who calls this? -->
                <div class="tree-col">
                  <h3>Kto wywołuje ten symbol? ({{ selectedInEdges.length }})</h3>
                  <div v-if="selectedInEdges.length === 0" class="empty-tree">
                    Brak wywołań przychodzących (potencjalny punkt wejścia lub martwy kod)
                  </div>
                  <div
                    v-for="e in selectedInEdges"
                    :key="e.from + e.line"
                    class="call-item"
                  >
                    <span class="text-success">↳</span>
                    <span class="caller-id">{{ e.from }}</span>
                    <span class="call-line">linia {{ e.line }}</span>
                  </div>
                </div>

                <!-- Outbound: Who does this call? -->
                <div class="tree-col">
                  <h3>Co ten symbol wywołuje? ({{ selectedOutEdges.length }})</h3>
                  <div v-if="selectedOutEdges.length === 0" class="empty-tree">
                    Symbol nie wywołuje żadnych innych funkcji (liść grafu)
                  </div>
                  <div
                    v-for="e in selectedOutEdges"
                    :key="e.to + e.line"
                    class="call-item"
                  >
                    <span class="text-danger">➜</span>
                    <span class="callee-id">{{ e.to }}</span>
                    <span class="call-type">[{{ e.type }}]</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Empty Canvas Prompt -->
          <div v-else class="canvas-empty-state">
            <div class="empty-icon">🕸️</div>
            <h3>Wybierz symbol z listy po lewej stronie</h3>
            <p class="text-muted">Code Lens prześledzi łańcuch wywołań wchodzących i wychodzących w czasie rzeczywistym.</p>
          </div>
        </section>
      </div>

      <!-- 2. DEAD CODE VIEW -->
      <div v-if="activeTab === 'deadCode'" class="view-panel table-view">
        <div class="panel-header-bar">
          <h2>💀 Wykryty Martwy Kod ({{ analysisData.deadCode?.deadNodes?.length || 0 }})</h2>
          <span class="panel-subtitle">
            Symbole, do których nie prowadzi żadna ścieżka od punktów wejściowych (indegree = 0 lub izolowane wyspy).
          </span>
        </div>

        <div class="nano-table-container">
          <table class="nano-table">
            <thead>
              <tr>
                <th>Typ</th>
                <th>Nazwa Symbolu</th>
                <th>Plik i Pozycja</th>
                <th>Referencje</th>
                <th>Przyczyna</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="d in analysisData.deadCode?.deadNodes"
                :key="d.id"
              >
                <td><span class="nano-badge" :class="'badge-' + d.type">{{ d.type }}</span></td>
                <td class="font-mono font-bold">{{ d.name }}</td>
                <td class="font-mono text-muted">{{ d.file }}:{{ d.line }}</td>
                <td class="text-muted">{{ d.inDegree }} in / {{ d.outDegree }} out</td>
                <td class="text-warning">{{ d.reason }}</td>
              </tr>
              <tr v-if="!analysisData.deadCode?.deadNodes?.length">
                <td colspan="5" class="empty-cell">🎉 Brak wykrytego martwego kodu! Wszystkie symbole są powiązane.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 3. CYCLES VIEW -->
      <div v-if="activeTab === 'cycles'" class="view-panel table-view">
        <div class="panel-header-bar">
          <h2>🔴 Wykryte Pętle i Cykle Wywołań ({{ analysisData.cycles?.length || 0 }})</h2>
          <span class="panel-subtitle">
            Cykliczne relacje wywołań (np. A wywołuje B, B wywołuje A) grożące pętlami nieskończonymi lub wyciekami pamięci.
          </span>
        </div>

        <div v-if="analysisData.cycles?.length === 0" class="clean-state-box">
          <div class="clean-icon">✅</div>
          <h3>Graf jest w 100% acykliczny (DAG)!</h3>
          <p>W analizowanym kodzie nie wykryto żadnych rekurencji wzajemnych ani zapętlonych łańcuchów.</p>
        </div>

        <div v-else class="cycles-list">
          <div
            v-for="(c, idx) in analysisData.cycles"
            :key="idx"
            class="nano-card cycle-card"
          >
            <div class="cycle-header">
              <span class="cycle-num">Cykl #{{ idx + 1 }}</span>
              <span class="cycle-len">Długość ścieżki: {{ c.length }}</span>
            </div>
            <div class="cycle-chain">
              <div v-for="(nodeId, nIdx) in c.cycle" :key="nIdx" class="chain-step">
                <span class="step-num">{{ nIdx + 1 }}.</span>
                <span class="step-id">{{ nodeId }}</span>
                <span v-if="nIdx < c.cycle.length - 1" class="step-arrow">↳</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 4. METRICS VIEW -->
      <div v-if="activeTab === 'metrics'" class="view-panel metrics-view">
        <div class="nano-metric-grid">
          <div class="nano-metric-card">
            <div class="nano-metric-val">{{ analysisData.stats?.totalFiles || 0 }}</div>
            <div class="nano-metric-label">Przeskanowane Pliki</div>
          </div>
          <div class="nano-metric-card">
            <div class="nano-metric-val">{{ analysisData.stats?.totalNodes || 0 }}</div>
            <div class="nano-metric-label">Zadeklarowane Symbole</div>
          </div>
          <div class="nano-metric-card">
            <div class="nano-metric-val">{{ analysisData.stats?.totalEdges || 0 }}</div>
            <div class="nano-metric-label">Krawędzie Wywołań (Calls)</div>
          </div>
          <div class="nano-metric-card">
            <div class="nano-metric-val" :class="analysisData.cycles?.length > 0 ? 'text-danger' : 'text-success'">
              {{ analysisData.cycles?.length || 0 }}
            </div>
            <div class="nano-metric-label">Wykryte Cykle</div>
          </div>
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.code-lens-app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.app-header {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 48px;
  background: var(--nano-bg-card-elevated, #0f172a);
  border-bottom: 1px solid var(--nano-border-subtle, rgba(255, 255, 255, 0.08));
  padding: 0 16px;
  user-select: none;
}

.brand { display: flex; align-items: center; gap: 8px; }
.brand-logo { font-size: 1.2rem; }
.brand-title { display: flex; align-items: baseline; gap: 6px; }
.brand-name { font-weight: 700; font-size: 0.95rem; color: var(--nano-state-active, #00f2fe); }
.scan-bar { flex: 1; max-width: 550px; }

.main-content { flex: 1; overflow: hidden; display: flex; }
.graph-view { display: flex; width: 100%; height: 100%; }

.symbols-sidebar {
  width: 320px;
  background: var(--nano-bg-code, #0b1120);
  border-right: 1px solid var(--nano-border-subtle, rgba(255, 255, 255, 0.08));
  display: flex;
  flex-direction: column;
}
.sidebar-header {
  padding: 12px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(255, 255, 255, 0.08));
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.filter-pills { display: flex; gap: 4px; }
.symbols-list { flex: 1; overflow-y: auto; }
.symbol-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(255, 255, 255, 0.03));
  cursor: pointer;
  transition: background-color 0.1s;
}
.symbol-row:hover { background: var(--nano-bg-hover, rgba(255, 255, 255, 0.04)); }
.symbol-row.is-selected {
  background: color-mix(in srgb, var(--nano-state-active, #00f2fe) 12%, transparent);
  border-left: 2px solid var(--nano-state-active, #00f2fe);
}
.symbol-info { overflow: hidden; }
.symbol-name { font-size: 0.8rem; font-weight: 600; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.symbol-file { font-size: 0.68rem; color: var(--nano-text-muted, #64748b); font-family: monospace; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.empty-list { padding: 20px; text-align: center; color: var(--nano-text-muted, #64748b); font-size: 0.75rem; }

.badge-function { background: rgba(59, 130, 246, 0.2); color: #60a5fa; }
.badge-component { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
.badge-class { background: rgba(168, 85, 247, 0.2); color: #c084fc; }
.badge-module { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }

.graph-canvas-container { flex: 1; background: var(--nano-bg-app, #060911); overflow-y: auto; padding: 24px; }
.canvas-empty-state { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; color: var(--nano-text-muted, #64748b); text-align: center; }
.empty-icon { font-size: 3rem; margin-bottom: 12px; }

.node-detail-panel { margin-bottom: 20px; }
.detail-title { display: flex; align-items: center; gap: 10px; }
.detail-title h2 { margin: 0; font-size: 1.15rem; color: var(--nano-text-main, #f8fafc); }
.detail-path { font-size: 0.75rem; color: var(--nano-text-muted, #64748b); margin-bottom: 16px; }

.call-tree-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.tree-col h3 { font-size: 0.85rem; color: var(--nano-text-secondary, #cbd5e1); margin-bottom: 12px; padding-bottom: 6px; border-bottom: 1px solid var(--nano-border-subtle, rgba(255, 255, 255, 0.08)); }
.empty-tree { font-size: 0.75rem; color: var(--nano-text-muted, #64748b); font-style: italic; }
.call-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; background: var(--nano-bg-card, rgba(255, 255, 255, 0.03)); border-radius: var(--nano-radius-sm, 4px); margin-bottom: 4px; font-size: 0.75rem; }
.caller-id, .callee-id { font-family: monospace; color: var(--nano-text-main, #e2e8f0); word-break: break-all; }
.call-line, .call-type { margin-left: auto; color: var(--nano-text-muted, #64748b); font-size: 0.68rem; }

.table-view { flex: 1; display: flex; flex-direction: column; padding: 20px 24px; overflow-y: auto; }
.panel-header-bar h2 { margin: 0; font-size: 1.1rem; color: var(--nano-text-main, #f8fafc); }
.panel-subtitle { font-size: 0.78rem; color: var(--nano-text-muted, #94a3b8); margin-top: 4px; display: block; margin-bottom: 16px; }
.empty-cell { text-align: center; padding: 30px; color: var(--nano-state-success, #4ade80); }

.clean-state-box { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 60px 0; text-align: center; color: var(--nano-text-muted, #94a3b8); }
.clean-icon { font-size: 3rem; margin-bottom: 12px; }

.cycles-list { display: flex; flex-direction: column; gap: 12px; }
.cycle-card { border-color: rgba(239, 68, 68, 0.3); background: rgba(239, 68, 68, 0.05); }
.cycle-card .nano-card-body { padding: 12px 16px; }
.cycle-header { display: flex; justify-content: space-between; margin-bottom: 8px; }
.cycle-num { font-weight: 700; color: #f87171; font-size: 0.85rem; }
.cycle-len { font-size: 0.75rem; color: var(--nano-text-muted, #94a3b8); }
.cycle-chain { display: flex; flex-direction: column; gap: 4px; }
.chain-step { display: flex; align-items: center; gap: 8px; font-family: monospace; font-size: 0.75rem; }
.step-num { color: var(--nano-text-muted, #64748b); }
.step-id { color: var(--nano-text-main, #e2e8f0); }
.step-arrow { color: #f87171; }

.metrics-view { padding: 24px; }
</style>
