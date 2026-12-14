<script setup>
import { computed } from 'vue';

const props = defineProps({
  analysis: { type: Object, required: true },
  moduleGraph: { type: Object, required: true },
  meta: { type: Object, default: () => ({}) }
});

const emit = defineEmits(['select-file', 'open-tab']);

const health = computed(() => props.analysis?.health || { score: 0, grade: '—', pillars: [] });
const stats = computed(() => props.analysis?.stats || {});
const coverage = computed(() => props.analysis?.coverage || { available: false, summary: null });
const testPairing = computed(() => props.analysis?.testPairing || { pairedSourceFiles: 0, totalSourceFiles: 0, testPairingPct: 0, testFilesCount: 0 });
const hotspots = computed(() => props.analysis?.hotspots || []);
const layers = computed(() => props.moduleGraph?.layers || []);

const scoreRingStyle = computed(() => {
  const score = Math.max(0, Math.min(100, Number(health.value.score) || 0));
  const color = score >= 80 ? '#4ade80' : score >= 60 ? '#facc15' : '#f87171';
  return {
    '--ring-pct': `${score}%`,
    '--ring-color': color
  };
});

const riskBadgeClass = (score) => {
  if (score >= 70) return 'risk-high';
  if (score >= 40) return 'risk-med';
  return 'risk-low';
};
</script>

<template>
  <div class="overview-grid nano-scrollbar">
    <!-- Top Row: Score Card + 6 Pillars + KPIs -->
    <section class="overview-hero">
      <div class="nano-card score-card">
        <div class="score-ring" :style="scoreRingStyle">
          <div class="score-ring-inner">
            <div class="score-val">{{ health.score }}</div>
            <div class="score-grade">Ocena {{ health.grade }}</div>
          </div>
        </div>
        <div class="score-meta">
          <h2>Zdrowie Architektury</h2>
          <p class="text-muted">
            {{ meta.prodFilesCount || 0 }} plików źródłowych · {{ meta.testFilesCount || 0 }} plików testowych ·
            {{ stats.totalCodeLoc || 0 }} LOC
          </p>
          <div class="score-chips">
            <button
              type="button"
              class="metric-chip"
              :class="(analysis.cycles?.length || 0) > 0 ? 'chip-danger' : 'chip-ok'"
              @click="emit('open-tab', 'audit')"
            >
              Cykle: {{ analysis.moduleCycles?.length || 0 }} mod / {{ analysis.symbolCycles?.length || 0 }} sym
            </button>
            <button
              type="button"
              class="metric-chip chip-info"
              @click="emit('open-tab', 'quality')"
            >
              <template v-if="coverage.available && coverage.summary">
                Pokrycie V8: {{ coverage.summary.linePct }}% linii
              </template>
              <template v-else>
                Pary testów: {{ testPairing.pairedSourceFiles }}/{{ testPairing.totalSourceFiles }} ({{ testPairing.testPairingPct }}%)
              </template>
            </button>
            <button
              type="button"
              class="metric-chip"
              :class="(analysis.deadCode?.deadNodes?.length || 0) > 0 ? 'chip-warn' : 'chip-ok'"
              @click="emit('open-tab', 'audit')"
            >
              Martwy kod: {{ analysis.deadCode?.deadNodes?.length || 0 }}
            </button>
            <button
              type="button"
              class="metric-chip"
              :class="(analysis.duplicates?.totalBlocks || 0) > 0 ? 'chip-warn' : 'chip-ok'"
              @click="emit('open-tab', 'audit')"
            >
              Duplikaty: {{ analysis.duplicates?.duplicationPct || 0 }}%
            </button>
          </div>
        </div>
      </div>

      <div class="nano-card pillars-card">
        <h3>6 Filarów Jakości</h3>
        <div class="pillars-list">
          <div v-for="p in health.pillars" :key="p.id" class="pillar-row">
            <div class="pillar-head">
              <span class="pillar-label">{{ p.label }}</span>
              <span class="pillar-score font-mono">{{ p.score }} / {{ p.max }}</span>
            </div>
            <div class="pillar-track">
              <div
                class="pillar-fill"
                :class="p.pct >= 80 ? 'fill-ok' : p.pct >= 55 ? 'fill-warn' : 'fill-danger'"
                :style="{ width: `${p.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Quick Stat Tiles -->
    <section class="kpi-strip">
      <div class="kpi-box">
        <div class="kpi-num">{{ stats.totalNodes || 0 }}</div>
        <div class="kpi-lbl">Symbole AST</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-num">{{ stats.moduleDependencies || 0 }}</div>
        <div class="kpi-lbl">Importy modułów</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-num">{{ (stats.maxLayer || 0) + 1 }}</div>
        <div class="kpi-lbl">Warstwy DAG</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-num">{{ stats.avgCyclomatic || 1 }} / {{ stats.maxCyclomatic || 1 }}</div>
        <div class="kpi-lbl">McCabe (śr. / max)</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-num">{{ stats.maxNesting || 0 }}</div>
        <div class="kpi-lbl">Max zagnieżdżenie</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-num">{{ analysis.hygieneIssues?.length || 0 }}</div>
        <div class="kpi-lbl">Uwagi higieny</div>
      </div>
    </section>

    <!-- Bottom Row: Top Risk Hotspots + Topological Layers -->
    <section class="overview-split">
      <div class="nano-card panel-card">
        <div class="panel-card-head">
          <h3>Hotspoty Ryzyka (CRAP &amp; Blast Radius)</h3>
          <span class="text-muted panel-hint">Kliknij plik, aby otworzyć w DAG i inspektorze kodu</span>
        </div>
        <div class="table-wrap">
          <table class="mini-table">
            <thead>
              <tr>
                <th>Plik</th>
                <th>Ryzyko</th>
                <th>McCabe</th>
                <th>LOC</th>
                <th>Blast</th>
                <th>Pokrycie</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="h in hotspots"
                :key="h.file"
                class="clickable-row"
                @click="emit('select-file', h.file)"
              >
                <td class="font-mono file-cell">{{ h.file }}</td>
                <td>
                  <span class="risk-pill font-mono" :class="riskBadgeClass(h.hotspotScore)">
                    {{ h.hotspotScore }}
                  </span>
                </td>
                <td class="font-mono">{{ h.maxCyclomatic }}</td>
                <td class="font-mono text-muted">{{ h.codeLoc }}</td>
                <td class="font-mono">{{ h.blastRadius }}</td>
                <td class="font-mono">
                  <span v-if="h.coverageLinePct !== null" :class="h.coverageLinePct >= 70 ? 'text-success' : 'text-warning'">
                    {{ h.coverageLinePct }}%
                  </span>
                  <span v-else-if="h.hasMatchingTest" class="text-info">para test.</span>
                  <span v-else class="text-muted">brak</span>
                </td>
              </tr>
              <tr v-if="hotspots.length === 0">
                <td colspan="6" class="empty-td text-muted">Brak przeskanowanych plików</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="nano-card panel-card">
        <div class="panel-card-head">
          <h3>Warstwy Topologiczne (L0 → L{{ stats.maxLayer || 0 }})</h3>
          <span class="text-muted panel-hint">Wyznaczone przez @gkucmierz/algorithms</span>
        </div>
        <div class="layers-stack">
          <div v-for="layer in layers" :key="layer.level" class="layer-band">
            <div class="layer-tag font-mono">L{{ layer.level }}</div>
            <div class="layer-files">
              <button
                v-for="f in layer.nodes"
                :key="f"
                type="button"
                class="layer-file-btn font-mono"
                @click="emit('select-file', f)"
              >
                {{ f }}
              </button>
            </div>
          </div>
          <div v-if="layers.length === 0" class="empty-td text-muted">Brak warstw modułów</div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.overview-grid {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.overview-hero {
  display: grid;
  grid-template-columns: minmax(340px, 1.2fr) minmax(300px, 1fr);
  gap: 16px;
}

.score-card {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 20px;
}

.score-ring {
  width: 116px;
  height: 116px;
  flex-shrink: 0;
  border-radius: 50%;
  background: conic-gradient(var(--ring-color) var(--ring-pct), rgba(148, 163, 184, 0.16) 0);
  display: flex;
  align-items: center;
  justify-content: center;
}

.score-ring-inner {
  width: 92px;
  height: 92px;
  border-radius: 50%;
  background: var(--nano-bg-card, #111622);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.score-val {
  font-size: 1.9rem;
  font-weight: 800;
  line-height: 1;
}

.score-grade {
  margin-top: 4px;
  font-size: 0.72rem;
  color: var(--nano-text-muted, #94a3b8);
  font-weight: 600;
}

.score-meta h2 {
  margin: 0 0 6px;
  font-size: 1.15rem;
}

.score-meta p {
  margin: 0 0 12px;
  font-size: 0.82rem;
}

.score-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.metric-chip {
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.2));
  background: rgba(148, 163, 184, 0.08);
  color: inherit;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
}

.metric-chip:hover {
  border-color: var(--nano-state-active, #38bdf8);
}

.chip-ok { border-color: rgba(74, 222, 128, 0.35); color: #4ade80; background: rgba(74, 222, 128, 0.08); }
.chip-warn { border-color: rgba(250, 204, 21, 0.35); color: #facc15; background: rgba(250, 204, 21, 0.08); }
.chip-danger { border-color: rgba(248, 113, 113, 0.45); color: #f87171; background: rgba(248, 113, 113, 0.12); }
.chip-info { border-color: rgba(56, 189, 248, 0.35); color: #38bdf8; background: rgba(56, 189, 248, 0.08); }

.pillars-card {
  padding: 16px 20px;
}

.pillars-card h3 {
  margin: 0 0 12px;
  font-size: 0.92rem;
}

.pillars-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pillar-head {
  display: flex;
  justify-content: space-between;
  font-size: 0.76rem;
  margin-bottom: 3px;
}

.pillar-track {
  height: 7px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.14);
  overflow: hidden;
}

.pillar-fill {
  height: 100%;
  border-radius: 999px;
}

.fill-ok { background: #4ade80; }
.fill-warn { background: #facc15; }
.fill-danger { background: #f87171; }

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(6, minmax(110px, 1fr));
  gap: 10px;
}

.kpi-box {
  background: var(--nano-bg-card, #111622);
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.14));
  border-radius: 10px;
  padding: 12px 14px;
}

.kpi-num {
  font-size: 1.25rem;
  font-weight: 800;
  line-height: 1.15;
}

.kpi-lbl {
  margin-top: 4px;
  font-size: 0.72rem;
  color: var(--nano-text-muted, #94a3b8);
}

.overview-split {
  display: grid;
  grid-template-columns: minmax(420px, 1.3fr) minmax(300px, 1fr);
  gap: 16px;
}

.panel-card {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.panel-card-head h3 {
  margin: 0;
  font-size: 0.94rem;
}

.panel-hint {
  font-size: 0.72rem;
}

.table-wrap {
  overflow-x: auto;
}

.mini-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}

.mini-table th,
.mini-table td {
  text-align: left;
  padding: 8px 8px;
  border-bottom: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.1));
}

.mini-table th {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--nano-text-muted, #94a3b8);
}

.clickable-row {
  cursor: pointer;
}

.clickable-row:hover {
  background: rgba(56, 189, 248, 0.08);
}

.file-cell {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.risk-pill {
  display: inline-block;
  min-width: 30px;
  text-align: center;
  padding: 2px 7px;
  border-radius: 6px;
  font-weight: 700;
  font-size: 0.74rem;
}

.risk-high { background: rgba(248, 113, 113, 0.18); color: #f87171; }
.risk-med { background: rgba(250, 204, 21, 0.16); color: #facc15; }
.risk-low { background: rgba(74, 222, 128, 0.16); color: #4ade80; }

.layers-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.layer-band {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(148, 163, 184, 0.05);
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.1));
}

.layer-tag {
  flex-shrink: 0;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 0.72rem;
  font-weight: 700;
  background: rgba(56, 189, 248, 0.14);
  color: #38bdf8;
}

.layer-files {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.layer-file-btn {
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.18));
  background: var(--nano-bg-card, #111622);
  color: inherit;
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 0.72rem;
  cursor: pointer;
}

.layer-file-btn:hover {
  border-color: var(--nano-state-active, #38bdf8);
  color: #38bdf8;
}

.empty-td {
  text-align: center;
  padding: 20px;
  font-size: 0.8rem;
}

@media (max-width: 1020px) {
  .overview-hero,
  .overview-split {
    grid-template-columns: 1fr;
  }
  .kpi-strip {
    grid-template-columns: repeat(3, minmax(100px, 1fr));
  }
}
</style>
