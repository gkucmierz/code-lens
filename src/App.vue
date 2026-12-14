<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { sealFetch } from '@gkucmierz/local-seal/client';
import { NanoSelect, NanoSwitch, NanoModal, useTheme } from '@gkucmierz/nano-ui';
import HealthOverview from './components/HealthOverview.vue';
import DagGraphCanvas from './components/DagGraphCanvas.vue';
import CodeInspectorPanel from './components/CodeInspectorPanel.vue';

const { isDark, toggleTheme } = useTheme();

const isLiveMode = ref(false);
const availableProjects = ref([]);
const selectedProject = ref('code-lens');
const customPath = ref('');
const withCoverage = ref(false);
const isLoading = ref(false);
const errorMsg = ref('');
const activeTab = ref('overview'); // 'overview' | 'dag' | 'symbols' | 'quality' | 'audit'
const showHelpModal = ref(false);

const reportMeta = ref({});
const graphData = ref({ nodes: [], edges: [], stats: {} });
const moduleGraphData = ref({ nodes: [], edges: [], layers: [], maxLayer: 0, stats: {} });
const analysisData = ref({
  stats: {},
  health: { score: 0, grade: '—', pillars: [] },
  cycles: [],
  moduleCycles: [],
  symbolCycles: [],
  deadCode: { deadNodes: [], orphanFiles: [], deadRatio: 0 },
  duplicates: { blocks: [], totalBlocks: 0, duplicationPct: 0 },
  hygieneIssues: [],
  coverage: { available: false, summary: null, byFile: {} },
  testPairing: { testFilesCount: 0, pairedSourceFiles: 0, totalSourceFiles: 0, testPairingPct: 0 },
  fileMetrics: [],
  hotspots: []
});
const staticSources = ref({});

const selectedFile = ref('');
const selectedSymbol = ref(null);
const sourceCode = ref('');
const sourceLoading = ref(false);
const symbolSearch = ref('');
const symbolTypeFilter = ref('all');
const qualitySortKey = ref('hotspotScore');
const qualitySortDir = ref(-1);

const projectOptions = computed(() =>
  availableProjects.value.map((p) => ({ label: p, value: p }))
);

const applyReportPayload = (data) => {
  reportMeta.value = data.meta || {};
  graphData.value = data.graph || { nodes: [], edges: [], stats: {} };
  moduleGraphData.value = data.moduleGraph || { nodes: [], edges: [], layers: [], maxLayer: 0, stats: {} };
  analysisData.value = data.analysis || analysisData.value;
  if (data.sources) staticSources.value = data.sources;
  selectedFile.value = '';
  selectedSymbol.value = null;
  sourceCode.value = '';
  errorMsg.value = '';
};

const loadStaticSnapshot = async () => {
  isLiveMode.value = false;
  const snapRes = await fetch('/self-graph.json', { headers: { Accept: 'application/json' } });
  if (!snapRes.ok) throw new Error(`HTTP ${snapRes.status}`);
  const snap = await snapRes.json();
  selectedProject.value = snap.project || 'code-lens';
  availableProjects.value = [selectedProject.value];
  applyReportPayload(snap);
};

const runScan = async () => {
  if (!isLiveMode.value) {
    await loadStaticSnapshot();
    return;
  }
  isLoading.value = true;
  errorMsg.value = '';
  try {
    const params = new URLSearchParams();
    if (customPath.value.trim()) params.set('path', customPath.value.trim());
    else if (selectedProject.value) params.set('project', selectedProject.value);
    if (withCoverage.value) params.set('coverage', '1');

    const res = await sealFetch(`/api/scan?${params.toString()}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const data = await res.json();
    applyReportPayload(data);
  } catch (err) {
    errorMsg.value = `Błąd analizy: ${err.message}`;
  } finally {
    isLoading.value = false;
  }
};

const loadFileSource = async (relFile) => {
  if (!relFile) {
    sourceCode.value = '';
    return;
  }
  if (!isLiveMode.value) {
    sourceCode.value = staticSources.value[relFile] || '';
    return;
  }
  sourceLoading.value = true;
  try {
    const params = new URLSearchParams({ file: relFile });
    if (customPath.value.trim()) params.set('path', customPath.value.trim());
    else if (selectedProject.value) params.set('project', selectedProject.value);

    const res = await sealFetch(`/api/file?${params.toString()}`);
    if (!res.ok) {
      sourceCode.value = '';
      return;
    }
    const data = await res.json();
    sourceCode.value = data.content || '';
  } catch {
    sourceCode.value = '';
  } finally {
    sourceLoading.value = false;
  }
};

const handleSelectFile = (file, switchToDag = false) => {
  selectedSymbol.value = null;
  selectedFile.value = file;
  if (switchToDag) activeTab.value = 'dag';
  loadFileSource(file);
};

const handleSelectSymbol = (node) => {
  selectedSymbol.value = node;
  selectedFile.value = node?.file || '';
  if (node?.file) loadFileSource(node.file);
};

const handleSelectSymbolId = (symId) => {
  const found = graphData.value.nodes.find((n) => n.id === symId);
  if (found) handleSelectSymbol(found);
};

const clearInspector = () => {
  selectedFile.value = '';
  selectedSymbol.value = null;
  sourceCode.value = '';
};

const activeFileMetric = computed(() => {
  const f = selectedFile.value;
  if (!f) return null;
  return (analysisData.value.fileMetrics || []).find((m) => m.file === f) || null;
});

const activeModuleNode = computed(() => {
  const f = selectedFile.value;
  if (!f) return null;
  return (moduleGraphData.value.nodes || []).find((n) => n.file === f) || null;
});

const selectedInEdges = computed(() => {
  if (!selectedSymbol.value) return [];
  return graphData.value.edges.filter((e) => e.to === selectedSymbol.value.id);
});

const selectedOutEdges = computed(() => {
  if (!selectedSymbol.value) return [];
  return graphData.value.edges.filter((e) => e.from === selectedSymbol.value.id);
});

const filteredSymbols = computed(() => {
  const q = symbolSearch.value.toLowerCase().trim();
  const ft = symbolTypeFilter.value;
  return (graphData.value.nodes || []).filter((node) => {
    if (ft !== 'all' && node.type !== ft) return false;
    if (!q) return true;
    return (
      (node.name && node.name.toLowerCase().includes(q)) ||
      (node.file && node.file.toLowerCase().includes(q))
    );
  });
});

const sortedQualityRows = computed(() => {
  const rows = [...(analysisData.value.fileMetrics || [])];
  const key = qualitySortKey.value;
  const dir = qualitySortDir.value;
  rows.sort((a, b) => {
    const va = a[key] ?? -1;
    const vb = b[key] ?? -1;
    if (key === 'file') return String(va).localeCompare(String(vb)) * dir;
    return (Number(va) - Number(vb)) * dir;
  });
  return rows;
});

const toggleQualitySort = (key) => {
  if (qualitySortKey.value === key) {
    qualitySortDir.value = -qualitySortDir.value;
  } else {
    qualitySortKey.value = key;
    qualitySortDir.value = key === 'file' ? 1 : -1;
  }
};

const auditBadgeCount = computed(() =>
  (analysisData.value.cycles?.length || 0) +
  (analysisData.value.deadCode?.deadNodes?.length || 0) +
  (analysisData.value.duplicates?.totalBlocks || 0)
);

const onProjectSelect = (val) => {
  selectedProject.value = val;
  customPath.value = '';
  runScan();
};

const onKeydown = (e) => {
  if (e.defaultPrevented) return;
  const tag = e.target?.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;

  if (e.key === 'Escape' && showHelpModal.value) {
    showHelpModal.value = false;
  } else if (e.key === '?') {
    e.preventDefault();
    showHelpModal.value = !showHelpModal.value;
  } else if (e.key === 't' || e.key === 'T') {
    toggleTheme();
  }
};

const init = async () => {
  try {
    const res = await sealFetch('/api/status');
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      await loadStaticSnapshot();
      return;
    }
    const data = await res.json();
    isLiveMode.value = true;
    availableProjects.value = Array.isArray(data.projects) && data.projects.length > 0
      ? data.projects
      : [data.defaultProject || 'code-lens'];
    selectedProject.value = data.defaultProject || availableProjects.value[0];
    await runScan();
  } catch (err) {
    try {
      await loadStaticSnapshot();
    } catch {
      errorMsg.value = `Nie udało się załadować danych Code Lens: ${err.message}`;
    }
  }
};

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  init();
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="code-lens-app">
    <!-- Top Header -->
    <header class="app-header">
      <a class="brand" href="/" @click.prevent="activeTab = 'overview'">
        <svg class="brand-svg" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7" />
          <path d="M21 21l-4.35-4.35" />
          <path d="M8.5 11h5M11 8.5v5" />
        </svg>
        <span class="brand-name">Code Lens</span>
        <span class="version-pill font-mono">v2</span>
      </a>

      <!-- Project Switcher & Scan Controls -->
      <div class="scan-controls">
        <div v-if="isLiveMode && projectOptions.length > 0" class="project-select-wrap">
          <NanoSelect
            :model-value="selectedProject"
            :options="projectOptions"
            size="sm"
            placeholder="Projekt workspace..."
            @update:model-value="onProjectSelect"
          />
        </div>
        <input
          v-if="isLiveMode"
          v-model="customPath"
          type="text"
          class="nano-input path-input font-mono"
          placeholder="Lub ścieżka (np. lol-inspector/agent)"
          @keyup.enter="runScan"
        />
        <label v-if="isLiveMode" class="cov-toggle">
          <NanoSwitch v-model="withCoverage" size="sm" />
          <span>Pokrycie V8</span>
        </label>
        <button
          v-if="isLiveMode"
          type="button"
          class="hdr-btn hdr-btn-primary"
          :disabled="isLoading"
          @click="runScan"
        >
          {{ isLoading ? 'Skan…' : 'Skanuj' }}
        </button>
        <span v-else class="static-pill font-mono">Showcase: {{ selectedProject }}</span>
      </div>

      <!-- Navigation Tabs -->
      <nav class="nav-tabs">
        <button type="button" class="nav-tab" :class="{ active: activeTab === 'overview' }" @click="activeTab = 'overview'">
          Zdrowie
          <span class="tab-badge font-mono">{{ analysisData.health?.score ?? 0 }}</span>
        </button>
        <button type="button" class="nav-tab" :class="{ active: activeTab === 'dag' }" @click="activeTab = 'dag'">
          Graf DAG
          <span class="tab-badge font-mono">{{ moduleGraphData.nodes?.length || 0 }}</span>
        </button>
        <button type="button" class="nav-tab" :class="{ active: activeTab === 'symbols' }" @click="activeTab = 'symbols'">
          Symbole
          <span class="tab-badge font-mono">{{ graphData.nodes?.length || 0 }}</span>
        </button>
        <button type="button" class="nav-tab" :class="{ active: activeTab === 'quality' }" @click="activeTab = 'quality'">
          Złożoność &amp; V8
        </button>
        <button type="button" class="nav-tab" :class="{ active: activeTab === 'audit' }" @click="activeTab = 'audit'">
          Audyt
          <span class="tab-badge font-mono" :class="(analysisData.cycles?.length || 0) > 0 ? 'badge-err' : ''">
            {{ auditBadgeCount }}
          </span>
        </button>
      </nav>

      <!-- Utility Actions -->
      <div class="util-actions">
        <button type="button" class="hdr-btn hdr-icon" aria-label="Zmień motyw" @click="toggleTheme">
          <svg v-if="isDark" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="5" />
            <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        </button>
        <button type="button" class="hdr-btn hdr-icon font-mono" aria-label="Skróty klawiszowe" @click="showHelpModal = true">
          ?
        </button>
      </div>
    </header>

    <div v-if="errorMsg" class="nano-alert nano-alert-danger err-strip">
      {{ errorMsg }}
    </div>

    <main class="main-content">
      <!-- 1. HEALTH OVERVIEW -->
      <HealthOverview
        v-if="activeTab === 'overview'"
        :analysis="analysisData"
        :module-graph="moduleGraphData"
        :meta="reportMeta"
        @select-file="(f) => handleSelectFile(f, true)"
        @open-tab="(t) => (activeTab = t)"
      />

      <!-- 2. INTERACTIVE LAYERED DAG + CODE INSPECTOR -->
      <div v-if="activeTab === 'dag'" class="split-workspace">
        <DagGraphCanvas
          :module-graph="moduleGraphData"
          :selected-file="selectedFile"
          @select-file="(f) => handleSelectFile(f, false)"
        />
        <CodeInspectorPanel
          :file-metric="activeFileMetric"
          :module-node="activeModuleNode"
          :source-code="sourceCode"
          :source-loading="sourceLoading"
          @select-file="(f) => handleSelectFile(f, false)"
          @close="clearInspector"
        />
      </div>

      <!-- 3. SYMBOL CALL GRAPH EXPLORER -->
      <div v-if="activeTab === 'symbols'" class="split-workspace">
        <aside class="symbols-sidebar">
          <div class="sidebar-top">
            <input
              v-model="symbolSearch"
              type="text"
              class="nano-input"
              placeholder="Szukaj symbolu lub pliku..."
            />
            <div class="pill-row">
              <button
                v-for="t in ['all', 'function', 'method', 'class', 'component']"
                :key="t"
                type="button"
                class="pill-btn"
                :class="{ active: symbolTypeFilter === t }"
                @click="symbolTypeFilter = t"
              >
                {{ t === 'all' ? 'Wszystkie' : t }}
              </button>
            </div>
          </div>
          <div class="symbols-list nano-scrollbar">
            <button
              v-for="node in filteredSymbols"
              :key="node.id"
              type="button"
              class="symbol-row"
              :class="{ selected: selectedSymbol?.id === node.id }"
              @click="handleSelectSymbol(node)"
            >
              <span class="type-dot" :class="`dot-${node.type}`">{{ node.type.slice(0, 3) }}</span>
              <div class="sym-info">
                <div class="sym-name font-mono">{{ node.name }}</div>
                <div class="sym-meta font-mono text-muted">
                  {{ node.file }}:{{ node.line }} · C={{ node.cyclomatic || 1 }} · B={{ node.blastRadius || 0 }}
                </div>
              </div>
              <span v-if="node.isDead" class="dead-tag font-mono">dead</span>
            </button>
          </div>
        </aside>

        <CodeInspectorPanel
          class="flex-inspector"
          :file-metric="activeFileMetric"
          :module-node="activeModuleNode"
          :symbol-node="selectedSymbol"
          :in-edges="selectedInEdges"
          :out-edges="selectedOutEdges"
          :source-code="sourceCode"
          :source-loading="sourceLoading"
          @select-file="(f) => handleSelectFile(f, true)"
          @select-symbol-id="handleSelectSymbolId"
          @close="clearInspector"
        />
      </div>

      <!-- 4. COVERAGE & COMPLEXITY MATRIX -->
      <div v-if="activeTab === 'quality'" class="table-pane nano-scrollbar">
        <div class="pane-head">
          <h2>Pokrycie Testami, Złożoność i Coupling ({{ sortedQualityRows.length }} plików)</h2>
          <span class="text-muted pane-sub">
            Kliknij nagłówek kolumny, aby posortować; kliknij wiersz, aby otworzyć podgląd w DAG.
          </span>
        </div>

        <table class="data-table">
          <thead>
            <tr>
              <th @click="toggleQualitySort('file')">Plik</th>
              <th @click="toggleQualitySort('hotspotScore')">Ryzyko</th>
              <th @click="toggleQualitySort('crapScore')">CRAP</th>
              <th @click="toggleQualitySort('codeLoc')">LOC</th>
              <th @click="toggleQualitySort('maxCyclomatic')">McCabe</th>
              <th @click="toggleQualitySort('maxNesting')">Nest</th>
              <th @click="toggleQualitySort('layer')">Warstwa</th>
              <th @click="toggleQualitySort('instability')">Niestab. I</th>
              <th @click="toggleQualitySort('blastRadius')">Blast</th>
              <th @click="toggleQualitySort('coverageLinePct')">Pokrycie V8</th>
              <th @click="toggleQualitySort('churnCommits')">Churn 90d</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in sortedQualityRows"
              :key="row.file"
              class="clickable-row"
              @click="handleSelectFile(row.file, true)"
            >
              <td class="font-mono">{{ row.file }}</td>
              <td class="font-mono" :class="row.hotspotScore >= 70 ? 'text-danger' : row.hotspotScore >= 40 ? 'text-warning' : 'text-success'">
                {{ row.hotspotScore }}
              </td>
              <td class="font-mono">{{ row.crapScore }}</td>
              <td class="font-mono text-muted">{{ row.codeLoc }}</td>
              <td class="font-mono">{{ row.maxCyclomatic }}</td>
              <td class="font-mono">{{ row.maxNesting }}</td>
              <td class="font-mono">L{{ row.layer }}</td>
              <td class="font-mono">{{ row.instability.toFixed(2) }}</td>
              <td class="font-mono">{{ row.blastRadius }}</td>
              <td class="font-mono">
                <span v-if="row.coverageLinePct !== null" :class="row.coverageLinePct >= 70 ? 'text-success' : 'text-warning'">
                  {{ row.coverageLinePct }}%
                </span>
                <span v-else-if="row.hasMatchingTest" class="text-info">para test.</span>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="font-mono text-muted">{{ row.churnCommits }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 5. CYCLES, DEAD CODE, DUPLICATES & HYGIENE AUDIT -->
      <div v-if="activeTab === 'audit'" class="table-pane nano-scrollbar audit-stack">
        <!-- Cycles -->
        <section class="nano-card audit-card">
          <h3>Cykle Zależności ({{ analysisData.moduleCycles?.length || 0 }} modułowych · {{ analysisData.symbolCycles?.length || 0 }} funkcyjnych)</h3>
          <div v-if="!(analysisData.cycles?.length)" class="ok-box text-success">
            Graf modułów i wywołań jest w 100% acykliczny (DAG).
          </div>
          <div v-else class="cycle-grid">
            <div v-for="(c, i) in analysisData.cycles" :key="i" class="cycle-item">
              <div class="cycle-meta font-mono">
                <span class="text-danger">[{{ c.level }}]</span> długość {{ c.length }}
              </div>
              <div class="cycle-path font-mono">{{ c.cycle.join(' → ') }}</div>
            </div>
          </div>
        </section>

        <!-- Dead Code -->
        <section class="nano-card audit-card">
          <h3>Martwy Kod ({{ analysisData.deadCode?.deadNodes?.length || 0 }} symboli · {{ analysisData.deadCode?.orphanFiles?.length || 0 }} plików-sierot)</h3>
          <div v-if="!(analysisData.deadCode?.deadNodes?.length)" class="ok-box text-success">
            Wszystkie symbole są osiągalne z punktów wejścia.
          </div>
          <table v-else class="data-table">
            <thead>
              <tr>
                <th>Typ</th>
                <th>Symbol</th>
                <th>Plik</th>
                <th>Przyczyna</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="d in analysisData.deadCode.deadNodes"
                :key="d.id"
                class="clickable-row"
                @click="handleSelectFile(d.file, true)"
              >
                <td class="font-mono">{{ d.type }}</td>
                <td class="font-mono font-bold">{{ d.name }}</td>
                <td class="font-mono text-muted">{{ d.file }}:{{ d.line }}</td>
                <td class="text-warning">{{ d.reason }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <!-- Duplicate Blocks -->
        <section class="nano-card audit-card">
          <h3>Duplikaty Kodu ({{ analysisData.duplicates?.totalBlocks || 0 }} bloków · {{ analysisData.duplicates?.duplicationPct || 0 }}%)</h3>
          <div v-if="!(analysisData.duplicates?.blocks?.length)" class="ok-box text-success">
            Nie wykryto zduplikowanych bloków (≥ 6 linii).
          </div>
          <div v-else class="dup-list">
            <div v-for="(b, idx) in analysisData.duplicates.blocks" :key="idx" class="dup-item">
              <div class="dup-head font-mono">
                <button type="button" class="link-btn" @click="handleSelectFile(b.fileA, true)">
                  {{ b.fileA }}:{{ b.startLineA }}-{{ b.endLineA }}
                </button>
                <span class="text-muted">↔</span>
                <button type="button" class="link-btn" @click="handleSelectFile(b.fileB, true)">
                  {{ b.fileB }}:{{ b.startLineB }}-{{ b.endLineB }}
                </button>
                <span class="text-warning">({{ b.matchedLines }} linii)</span>
              </div>
              <div class="dup-preview font-mono text-muted">{{ b.preview }}</div>
            </div>
          </div>
        </section>

        <!-- Ecosystem Hygiene -->
        <section class="nano-card audit-card">
          <h3>Higiena Kodu i Ekosystemu ({{ analysisData.hygieneIssues?.length || 0 }})</h3>
          <div v-if="!(analysisData.hygieneIssues?.length)" class="ok-box text-success">
            Brak naruszeń reguł higieny.
          </div>
          <table v-else class="data-table">
            <thead>
              <tr>
                <th>Poziom</th>
                <th>Reguła</th>
                <th>Plik</th>
                <th>Opis</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(issue, idx) in analysisData.hygieneIssues"
                :key="idx"
                class="clickable-row"
                @click="handleSelectFile(issue.file, true)"
              >
                <td class="font-mono" :class="issue.severity === 'error' ? 'text-danger' : issue.severity === 'warn' ? 'text-warning' : 'text-info'">
                  {{ issue.severity.toUpperCase() }}
                </td>
                <td class="font-mono">{{ issue.rule }}</td>
                <td class="font-mono text-muted">{{ issue.file }}:{{ issue.line }}</td>
                <td>{{ issue.message }}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
    </main>

    <!-- Keyboard Shortcuts Help Modal -->
    <NanoModal
      v-model:visible="showHelpModal"
      title="Code Lens v2 — Skróty i Metryki"
      size="md"
      :show-footer="false"
      draggable
      storage-key="code-lens-help"
    >
      <div class="help-body">
        <div class="help-row"><kbd>T</kbd><span>Przełącz motyw jasny / ciemny</span></div>
        <div class="help-row"><kbd>?</kbd><span>Otwórz lub zamknij to okno pomocy</span></div>
        <div class="help-row"><kbd>ESC</kbd><span>Zamknij aktywne okno modalne</span></div>
        <hr class="help-sep" />
        <p class="help-note font-mono">
          CLI: clens ./projekt --coverage --ci --max-cycles=0 --min-score=70
        </p>
      </div>
    </NanoModal>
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
  gap: 12px;
  min-height: 52px;
  padding: 0 14px;
  background: var(--nano-bg-card-elevated, #0f172a);
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.14));
  user-select: none;
  flex-shrink: 0;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: inherit;
  text-decoration: none;
  flex-shrink: 0;
}

.brand-svg { color: var(--nano-state-active, #38bdf8); }
.brand-name { font-weight: 800; font-size: 0.94rem; }

.version-pill {
  font-size: 0.68rem;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #38bdf8;
  font-weight: 700;
}

.scan-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.project-select-wrap {
  width: 190px;
  flex-shrink: 0;
}

.path-input {
  width: 200px;
  height: 36px;
  font-size: 0.76rem;
}

.cov-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.76rem;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.static-pill {
  font-size: 0.75rem;
  color: var(--nano-text-muted, #94a3b8);
}

.hdr-btn {
  height: 36px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.22));
  background: transparent;
  color: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.hdr-btn:hover {
  border-color: var(--nano-state-active, #38bdf8);
}

.hdr-btn-primary {
  background: var(--nano-state-active, #38bdf8);
  color: #06101c;
  border-color: transparent;
}

.hdr-icon {
  width: 36px;
  padding: 0;
}

.nav-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.nav-tab {
  height: 36px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--nano-text-muted, #94a3b8);
  font-size: 0.78rem;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  line-height: 1;
  cursor: pointer;
}

.nav-tab:hover {
  color: var(--nano-text-main, #f8fafc);
  background: rgba(148, 163, 184, 0.08);
}

.nav-tab.active {
  color: var(--nano-text-main, #f8fafc);
  background: rgba(56, 189, 248, 0.14);
  border-color: rgba(56, 189, 248, 0.35);
}

.tab-badge {
  font-size: 0.68rem;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
}

.badge-err {
  background: rgba(248, 113, 113, 0.22);
  color: #f87171;
}

.util-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.err-strip {
  margin: 8px 16px 0;
}

.main-content {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.split-workspace {
  flex: 1;
  display: flex;
  min-width: 0;
  height: 100%;
}

.symbols-sidebar {
  width: 360px;
  border-right: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.14));
  background: var(--nano-bg-code, #0b101b);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}

.sidebar-top {
  padding: 12px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.12));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.pill-btn {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.18));
  background: transparent;
  color: var(--nano-text-muted, #94a3b8);
  font-size: 0.7rem;
  cursor: pointer;
}

.pill-btn.active {
  border-color: #38bdf8;
  color: #38bdf8;
  background: rgba(56, 189, 248, 0.12);
}

.symbols-list {
  flex: 1;
  overflow-y: auto;
}

.symbol-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: none;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.06));
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.symbol-row:hover {
  background: rgba(148, 163, 184, 0.06);
}

.symbol-row.selected {
  background: rgba(56, 189, 248, 0.14);
}

.type-dot {
  font-size: 0.65rem;
  font-weight: 700;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: 4px;
  flex-shrink: 0;
}

.dot-function { background: rgba(59, 130, 246, 0.2); color: #60a5fa; }
.dot-method { background: rgba(14, 165, 233, 0.2); color: #38bdf8; }
.dot-component { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
.dot-class { background: rgba(168, 85, 247, 0.2); color: #c084fc; }
.dot-module { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }

.sym-info {
  flex: 1;
  min-width: 0;
}

.sym-name {
  font-size: 0.78rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sym-meta {
  font-size: 0.68rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dead-tag {
  font-size: 0.66rem;
  padding: 2px 5px;
  border-radius: 4px;
  background: rgba(250, 204, 21, 0.16);
  color: #facc15;
}

.flex-inspector {
  flex: 1;
  width: auto;
  max-width: none;
}

.table-pane {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 32px;
}

.pane-head h2 {
  margin: 0 0 4px;
  font-size: 1.08rem;
}

.pane-sub {
  display: block;
  font-size: 0.76rem;
  margin-bottom: 14px;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}

.data-table th,
.data-table td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.1));
}

.data-table th {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--nano-text-muted, #94a3b8);
  cursor: pointer;
  user-select: none;
}

.data-table th:hover {
  color: var(--nano-state-active, #38bdf8);
}

.clickable-row { cursor: pointer; }
.clickable-row:hover { background: rgba(56, 189, 248, 0.08); }

.audit-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.audit-card {
  padding: 16px 18px;
}

.audit-card h3 {
  margin: 0 0 12px;
  font-size: 0.94rem;
}

.ok-box {
  font-size: 0.82rem;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(74, 222, 128, 0.08);
  border: 1px solid rgba(74, 222, 128, 0.25);
}

.cycle-grid,
.dup-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cycle-item,
.dup-item {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(148, 163, 184, 0.06);
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.12));
}

.cycle-meta { font-size: 0.72rem; margin-bottom: 4px; }
.cycle-path { font-size: 0.76rem; word-break: break-all; }

.dup-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 0.76rem;
  margin-bottom: 4px;
}

.link-btn {
  border: none;
  background: transparent;
  color: #38bdf8;
  font: inherit;
  padding: 0;
  cursor: pointer;
}

.dup-preview {
  font-size: 0.72rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.help-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 0.84rem;
}

.help-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.help-row kbd {
  min-width: 44px;
  text-align: center;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.3));
  font-family: 'JetBrains Mono', monospace;
  font-size: 0.75rem;
}

.help-sep {
  border: none;
  border-top: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.16));
  margin: 4px 0;
}

.help-note {
  margin: 0;
  font-size: 0.75rem;
  color: var(--nano-text-muted, #94a3b8);
}
</style>
