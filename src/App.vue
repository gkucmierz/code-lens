<script setup>
import { ref, computed, onMounted } from 'vue';

const scanPath = ref('');
const isLoading = ref(false);
const errorMsg = ref('');
const activeTab = ref('graph'); // 'graph' | 'deadCode' | 'cycles' | 'metrics'

const graphData = ref({ nodes: [], edges: [], stats: {} });
const analysisData = ref({ stats: {}, cycles: [], deadCode: { deadNodes: [], deadRatio: 0 } });
const selectedNode = ref(null);
const searchQuery = ref('');
const filterType = ref('all'); // 'all' | 'function' | 'component' | 'class'

// Fetch status and trigger initial scan
const init = async () => {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    if (data.defaultScanPath) {
      scanPath.value = data.defaultScanPath;
      await runScan();
    }
  } catch (err) {
    errorMsg.value = 'Nie udało się połączyć z API Code Lens: ' + err.message;
  }
};

const runScan = async () => {
  if (!scanPath.value) return;
  isLoading.value = true;
  errorMsg.value = '';
  selectedNode.value = null;

  try {
    const res = await fetch(`/api/scan?path=${encodeURIComponent(scanPath.value)}`);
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
          <span class="brand-badge">AST & Call Graph</span>
        </div>
      </div>

      <!-- Path Scanner Input -->
      <div class="scan-bar">
        <input
          v-model="scanPath"
          type="text"
          class="scan-input"
          placeholder="Ścieżka do skanowania (np. ./src lub /sciezka/do/projektu)"
          @keyup.enter="runScan"
        />
        <button
          class="btn-scan"
          :disabled="isLoading"
          @click="runScan"
        >
          {{ isLoading ? 'Analizowanie...' : 'Skanuj' }}
        </button>
      </div>

      <!-- Docked Navigation Tabs -->
      <nav class="nav-tabs">
        <button
          class="tab-btn"
          :class="{ 'is-active': activeTab === 'graph' }"
          @click="activeTab = 'graph'"
        >
          Graf Wywołań
          <span class="badge">{{ graphData.nodes.length }}</span>
        </button>
        <button
          class="tab-btn"
          :class="{ 'is-active': activeTab === 'deadCode' }"
          @click="activeTab = 'deadCode'"
        >
          Martwy Kod
          <span class="badge badge-warn">{{ analysisData.deadCode?.deadNodes?.length || 0 }}</span>
        </button>
        <button
          class="tab-btn"
          :class="{ 'is-active': activeTab === 'cycles' }"
          @click="activeTab = 'cycles'"
        >
          Cykle
          <span class="badge" :class="analysisData.cycles?.length > 0 ? 'badge-danger' : 'badge-ok'">
            {{ analysisData.cycles?.length || 0 }}
          </span>
        </button>
        <button
          class="tab-btn"
          :class="{ 'is-active': activeTab === 'metrics' }"
          @click="activeTab = 'metrics'"
        >
          Metryki
        </button>
      </nav>
    </header>

    <!-- Error Banner -->
    <div v-if="errorMsg" class="error-banner">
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
              class="search-input"
              placeholder="Szukaj symbolu lub pliku..."
            />
            <div class="filter-pills">
              <button
                class="pill-btn"
                :class="{ 'is-active': filterType === 'all' }"
                @click="filterType = 'all'"
              >
                Wszystkie
              </button>
              <button
                class="pill-btn"
                :class="{ 'is-active': filterType === 'function' }"
                @click="filterType = 'function'"
              >
                Funkcje
              </button>
              <button
                class="pill-btn"
                :class="{ 'is-active': filterType === 'component' }"
                @click="filterType = 'component'"
              >
                Komponenty
              </button>
            </div>
          </div>

          <div class="symbols-list">
            <div
              v-for="node in filteredNodes"
              :key="node.id"
              class="symbol-row"
              :class="{ 'is-selected': selectedNode?.id === node.id }"
              @click="selectNode(node)"
            >
              <span class="symbol-type-tag" :class="'type-' + node.type">{{ node.type }}</span>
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
        <section class="graph-canvas-container">
          <div v-if="selectedNode" class="node-detail-panel">
            <div class="detail-header">
              <div class="detail-title">
                <span class="detail-badge" :class="'type-' + selectedNode.type">{{ selectedNode.type }}</span>
                <h2>{{ selectedNode.name }}</h2>
              </div>
              <button class="btn-close" @click="clearSelection">✕</button>
            </div>
            <div class="detail-path">{{ selectedNode.file }}:{{ selectedNode.line }}</div>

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
                  <span class="arrow-in">↳</span>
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
                  <span class="arrow-out">➜</span>
                  <span class="callee-id">{{ e.to }}</span>
                  <span class="call-type">[{{ e.type }}]</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Empty Canvas Prompt -->
          <div v-else class="canvas-empty-state">
            <div class="empty-icon">🕸️</div>
            <h3>Wybierz symbol z listy po lewej stronie</h3>
            <p>Code Lens prześledzi łańcuch wywołań wchodzących i wychodzących w czasie rzeczywistym.</p>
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

        <div class="table-container">
          <table class="data-table">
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
                class="data-row"
              >
                <td><span class="symbol-type-tag" :class="'type-' + d.type">{{ d.type }}</span></td>
                <td class="code-cell font-bold">{{ d.name }}</td>
                <td class="file-cell">{{ d.file }}:{{ d.line }}</td>
                <td class="center-cell">{{ d.inDegree }} in / {{ d.outDegree }} out</td>
                <td class="reason-cell">{{ d.reason }}</td>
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
            class="cycle-card"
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
        <div class="metrics-grid">
          <div class="metric-card">
            <div class="metric-val">{{ analysisData.stats?.totalFiles || 0 }}</div>
            <div class="metric-label">Przeskanowane Pliki</div>
          </div>
          <div class="metric-card">
            <div class="metric-val">{{ analysisData.stats?.totalNodes || 0 }}</div>
            <div class="metric-label">Zadeklarowane Symbole</div>
          </div>
          <div class="metric-card">
            <div class="metric-val">{{ analysisData.stats?.totalEdges || 0 }}</div>
            <div class="metric-label">Krawędzie Wywołań (Calls)</div>
          </div>
          <div class="metric-card">
            <div class="metric-val" :class="analysisData.cycles?.length > 0 ? 'text-danger' : 'text-success'">
              {{ analysisData.cycles?.length || 0 }}
            </div>
            <div class="metric-label">Wykryte Cykle</div>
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
  background: #090d16;
  color: #f1f5f9;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  overflow: hidden;
}

/* Header */
.app-header {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 48px;
  background: #0f172a;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  padding: 0 16px;
  user-select: none;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
}
.brand-logo {
  font-size: 1.2rem;
}
.brand-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.brand-name {
  font-weight: 700;
  font-size: 0.95rem;
  color: #38bdf8;
}
.brand-badge {
  font-size: 0.65rem;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

/* Scan Bar */
.scan-bar {
  display: flex;
  align-items: center;
  flex: 1;
  max-width: 550px;
  background: rgba(15, 23, 42, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  overflow: hidden;
}
.scan-input {
  flex: 1;
  background: transparent;
  border: none;
  color: #e2e8f0;
  font-size: 0.78rem;
  padding: 6px 10px;
  outline: none;
  font-family: monospace;
}
.btn-scan {
  background: #0284c7;
  color: #fff;
  border: none;
  padding: 6px 14px;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s;
}
.btn-scan:hover:not(:disabled) {
  opacity: 0.9;
}
.btn-scan:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Docked Navigation Tabs */
.nav-tabs {
  display: flex;
  align-items: stretch;
  height: 100%;
  margin-left: auto;
}
.tab-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: none;
  border-left: 1px solid rgba(255, 255, 255, 0.08);
  color: #94a3b8;
  font-size: 0.8rem;
  font-weight: 600;
  padding: 0 16px;
  cursor: pointer;
  outline: none;
  transition: background 0.15s, color 0.15s;
}
.tab-btn:hover {
  background: rgba(255, 255, 255, 0.04);
  color: #f8fafc;
}
.tab-btn.is-active {
  background: rgba(56, 189, 248, 0.1);
  color: #38bdf8;
  box-shadow: inset 0 -2px 0 #38bdf8;
}
.badge {
  font-size: 0.65rem;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
}
.badge-warn {
  background: rgba(234, 179, 8, 0.2);
  color: #facc15;
}
.badge-danger {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}
.badge-ok {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

/* Error Banner */
.error-banner {
  background: rgba(239, 68, 68, 0.15);
  border-bottom: 1px solid #ef4444;
  color: #fca5a5;
  padding: 8px 16px;
  font-size: 0.8rem;
}

/* Main Content */
.main-content {
  flex: 1;
  overflow: hidden;
  display: flex;
}

/* Graph View */
.graph-view {
  display: flex;
  width: 100%;
  height: 100%;
}
.symbols-sidebar {
  width: 320px;
  background: #0b1120;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
}
.sidebar-header {
  padding: 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.search-input {
  background: rgba(15, 23, 42, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 4px;
  padding: 6px 10px;
  color: #f8fafc;
  font-size: 0.78rem;
  outline: none;
}
.filter-pills {
  display: flex;
  gap: 4px;
}
.pill-btn {
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #94a3b8;
  font-size: 0.7rem;
  padding: 2px 8px;
  border-radius: 4px;
  cursor: pointer;
  outline: none;
}
.pill-btn.is-active {
  background: rgba(56, 189, 248, 0.15);
  border-color: #38bdf8;
  color: #38bdf8;
}
.symbols-list {
  flex: 1;
  overflow-y: auto;
}
.symbol-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.03);
  cursor: pointer;
  transition: background 0.1s;
}
.symbol-row:hover {
  background: rgba(255, 255, 255, 0.03);
}
.symbol-row.is-selected {
  background: rgba(56, 189, 248, 0.12);
  border-left: 2px solid #38bdf8;
}
.symbol-type-tag {
  font-size: 0.62rem;
  padding: 2px 5px;
  border-radius: 3px;
  text-transform: uppercase;
  font-weight: 700;
}
.type-function { background: rgba(59, 130, 246, 0.2); color: #60a5fa; }
.type-component { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
.type-class { background: rgba(168, 85, 247, 0.2); color: #c084fc; }
.type-module { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
.symbol-info {
  overflow: hidden;
}
.symbol-name {
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.symbol-file {
  font-size: 0.68rem;
  color: #64748b;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  font-family: monospace;
}
.empty-list {
  padding: 20px;
  text-align: center;
  color: #64748b;
  font-size: 0.75rem;
}

/* Graph Canvas Container */
.graph-canvas-container {
  flex: 1;
  background: #060911;
  overflow-y: auto;
  padding: 24px;
}
.canvas-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #64748b;
  text-align: center;
}
.empty-icon {
  font-size: 3rem;
  margin-bottom: 12px;
}

/* Detail Panel */
.node-detail-panel {
  background: #0f172a;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  padding: 20px;
}
.detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.detail-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.detail-title h2 {
  margin: 0;
  font-size: 1.15rem;
  color: #f8fafc;
}
.btn-close {
  background: transparent;
  border: none;
  color: #94a3b8;
  font-size: 1.1rem;
  cursor: pointer;
}
.detail-path {
  font-size: 0.75rem;
  color: #64748b;
  font-family: monospace;
  margin-top: 4px;
  margin-bottom: 20px;
}

.call-tree-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}
.tree-col h3 {
  font-size: 0.85rem;
  color: #cbd5e1;
  margin-bottom: 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.empty-tree {
  font-size: 0.75rem;
  color: #64748b;
  font-style: italic;
}
.call-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: rgba(255, 255, 255, 0.02);
  border-radius: 4px;
  margin-bottom: 4px;
  font-size: 0.75rem;
}
.arrow-in { color: #38bdf8; }
.arrow-out { color: #4ade80; }
.caller-id, .callee-id {
  font-family: monospace;
  color: #e2e8f0;
  word-break: break-all;
}
.call-line, .call-type {
  margin-left: auto;
  color: #64748b;
  font-size: 0.68rem;
}

/* Table View */
.table-view {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 20px 24px;
  overflow-y: auto;
}
.panel-header-bar h2 {
  margin: 0;
  font-size: 1.1rem;
  color: #f8fafc;
}
.panel-subtitle {
  font-size: 0.78rem;
  color: #94a3b8;
  margin-top: 4px;
  display: block;
  margin-bottom: 16px;
}
.table-container {
  background: #0f172a;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  overflow: hidden;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}
.data-table th {
  background: rgba(255, 255, 255, 0.04);
  padding: 8px 12px;
  text-align: left;
  color: #94a3b8;
  font-weight: 600;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.data-table td {
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.03);
  color: #e2e8f0;
}
.code-cell { font-family: monospace; }
.font-bold { font-weight: 600; }
.file-cell { font-family: monospace; color: #94a3b8; }
.center-cell { color: #64748b; }
.reason-cell { color: #facc15; }
.empty-cell { text-align: center; padding: 30px; color: #4ade80; }

/* Cycles View */
.clean-state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 60px 0;
  text-align: center;
  color: #94a3b8;
}
.clean-icon { font-size: 3rem; margin-bottom: 12px; }
.cycles-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cycle-card {
  background: rgba(239, 68, 68, 0.05);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: 6px;
  padding: 12px 16px;
}
.cycle-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 8px;
}
.cycle-num {
  font-weight: 700;
  color: #f87171;
  font-size: 0.85rem;
}
.cycle-len {
  font-size: 0.75rem;
  color: #94a3b8;
}
.cycle-chain {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.chain-step {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: monospace;
  font-size: 0.75rem;
}
.step-num { color: #64748b; }
.step-id { color: #e2e8f0; }
.step-arrow { color: #f87171; }

/* Metrics View */
.metrics-view {
  padding: 24px;
}
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 16px;
}
.metric-card {
  background: #0f172a;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 20px;
  text-align: center;
}
.metric-val {
  font-size: 2.2rem;
  font-weight: 800;
  color: #38bdf8;
  margin-bottom: 4px;
}
.metric-label {
  font-size: 0.75rem;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
.text-danger { color: #f87171 !important; }
.text-success { color: #4ade80 !important; }
</style>
