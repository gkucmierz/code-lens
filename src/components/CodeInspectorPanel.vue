<script setup>
import { computed } from 'vue';
import { NanoCodeBlock } from '@gkucmierz/nano-ui';

const props = defineProps({
  fileMetric: { type: Object, default: null },
  moduleNode: { type: Object, default: null },
  symbolNode: { type: Object, default: null },
  inEdges: { type: Array, default: () => [] },
  outEdges: { type: Array, default: () => [] },
  sourceCode: { type: String, default: '' },
  sourceLoading: { type: Boolean, default: false }
});

const emit = defineEmits(['select-file', 'select-symbol-id', 'close']);

const activeFile = computed(() => props.fileMetric?.file || props.moduleNode?.file || props.symbolNode?.file || '');

const codeLang = computed(() => {
  const f = activeFile.value.toLowerCase();
  if (f.endsWith('.vue')) return 'vue';
  if (f.endsWith('.json')) return 'json';
  if (f.endsWith('.css')) return 'css';
  return 'js';
});

const uncoveredPreview = computed(() => {
  const list = props.fileMetric?.uncoveredLines || [];
  if (list.length === 0) return '';
  const shown = list.slice(0, 18).join(', ');
  return list.length > 18 ? `${shown} (+${list.length - 18})` : shown;
});
</script>

<template>
  <aside class="inspector-pane nano-scrollbar">
    <div v-if="activeFile" class="inspector-inner">
      <div class="insp-head">
        <div>
          <div class="insp-title font-mono">{{ symbolNode ? symbolNode.name : (moduleNode?.name || activeFile) }}</div>
          <div class="insp-path font-mono text-muted">
            {{ activeFile }}<template v-if="symbolNode">:{{ symbolNode.line }}</template>
          </div>
        </div>
        <button type="button" class="close-btn" @click="emit('close')">✕</button>
      </div>

      <!-- Architectural & Quality Metrics Badges -->
      <div v-if="fileMetric" class="insp-metrics">
        <div class="im-cell">
          <span class="im-k">Warstwa</span>
          <span class="im-v font-mono">L{{ fileMetric.layer }}</span>
        </div>
        <div class="im-cell">
          <span class="im-k">Niestabilność I</span>
          <span class="im-v font-mono">{{ fileMetric.instability.toFixed(2) }}</span>
        </div>
        <div class="im-cell">
          <span class="im-k">Blast Radius</span>
          <span class="im-v font-mono text-warning">{{ fileMetric.blastRadius }}</span>
        </div>
        <div class="im-cell">
          <span class="im-k">McCabe / Nest</span>
          <span class="im-v font-mono">{{ fileMetric.maxCyclomatic }} / {{ fileMetric.maxNesting }}</span>
        </div>
        <div class="im-cell">
          <span class="im-k">Pokrycie V8</span>
          <span class="im-v font-mono" :class="fileMetric.coverageLinePct >= 70 ? 'text-success' : 'text-warning'">
            {{ fileMetric.coverageLinePct !== null ? `${fileMetric.coverageLinePct}%` : (fileMetric.hasMatchingTest ? 'para test.' : 'brak') }}
          </span>
        </div>
        <div class="im-cell">
          <span class="im-k">CRAP / Ryzyko</span>
          <span class="im-v font-mono">{{ fileMetric.crapScore }} / {{ fileMetric.hotspotScore }}</span>
        </div>
      </div>

      <div v-if="uncoveredPreview" class="uncovered-box font-mono">
        <span class="text-warning">Niepokryte linie:</span> {{ uncoveredPreview }}
      </div>

      <!-- Module Dependencies & Blast Radius -->
      <div v-if="moduleNode && !symbolNode" class="dep-sections">
        <div class="dep-sec">
          <h4>Zależy od ({{ moduleNode.dependencies?.length || 0 }})</h4>
          <div v-if="!moduleNode.dependencies?.length" class="empty-msg text-muted">Brak importów wewnętrznych (liść L0)</div>
          <div class="dep-chips">
            <button
              v-for="dep in moduleNode.dependencies || []"
              :key="dep"
              type="button"
              class="dep-chip chip-up font-mono"
              @click="emit('select-file', dep)"
            >
              → {{ dep }}
            </button>
          </div>
        </div>

        <div class="dep-sec">
          <h4>Blast Radius — zależni bezpośrednio i pośrednio ({{ moduleNode.transitiveDependents?.length || 0 }})</h4>
          <div v-if="!moduleNode.transitiveDependents?.length" class="empty-msg text-muted">Brak zależnych modułów (korzeń)</div>
          <div class="dep-chips">
            <button
              v-for="dep in moduleNode.transitiveDependents || []"
              :key="dep"
              type="button"
              class="dep-chip chip-blast font-mono"
              @click="emit('select-file', dep)"
            >
              ← {{ dep }}
            </button>
          </div>
        </div>
      </div>

      <!-- Symbol Callers & Callees -->
      <div v-if="symbolNode" class="dep-sections">
        <div class="dep-sec">
          <h4>Wywołujący ({{ inEdges.length }})</h4>
          <div v-if="!inEdges.length" class="empty-msg text-muted">Brak referencji przychodzących</div>
          <div class="dep-chips">
            <button
              v-for="e in inEdges"
              :key="e.from + ':' + e.line"
              type="button"
              class="dep-chip chip-blast font-mono"
              @click="emit('select-symbol-id', e.from)"
            >
              ↳ {{ e.from }} ({{ e.type }}:{{ e.line }})
            </button>
          </div>
        </div>

        <div class="dep-sec">
          <h4>Wywoływane ({{ outEdges.length }})</h4>
          <div v-if="!outEdges.length" class="empty-msg text-muted">Brak wywołań wychodzących</div>
          <div class="dep-chips">
            <button
              v-for="e in outEdges"
              :key="e.to + ':' + e.line"
              type="button"
              class="dep-chip chip-up font-mono"
              @click="emit('select-symbol-id', e.to)"
            >
              ➜ {{ e.to }} ({{ e.type }}:{{ e.line }})
            </button>
          </div>
        </div>
      </div>

      <!-- Source Preview powered by NanoCodeBlock -->
      <div class="source-wrap">
        <div v-if="sourceLoading" class="empty-msg text-muted">Wczytywanie podglądu źródła…</div>
        <NanoCodeBlock
          v-else-if="sourceCode"
          :title="activeFile"
          :lang="codeLang"
          :code="sourceCode"
          :allow-wrap="true"
        />
        <div v-else class="empty-msg text-muted">Podgląd źródła niedostępny dla tego pliku w bieżącym trybie.</div>
      </div>
    </div>

    <div v-else class="inspector-empty text-muted">
      <div class="empty-mark">🧭</div>
      <p>Wybierz węzeł w grafie DAG lub wiersz tabeli, aby zbadać Blast Radius, pokrycie V8 i kod źródłowy.</p>
    </div>
  </aside>
</template>

<style scoped>
.inspector-pane {
  width: 460px;
  max-width: 48vw;
  border-left: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.14));
  background: var(--nano-bg-code, #0b101b);
  overflow-y: auto;
  flex-shrink: 0;
}

.inspector-inner {
  padding: 14px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.insp-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.insp-title {
  font-size: 0.96rem;
  font-weight: 700;
  word-break: break-word;
}

.insp-path {
  font-size: 0.72rem;
  margin-top: 2px;
  word-break: break-all;
}

.close-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.2));
  background: transparent;
  color: inherit;
  cursor: pointer;
  flex-shrink: 0;
}

.close-btn:hover {
  border-color: var(--nano-state-active, #38bdf8);
}

.insp-metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.im-cell {
  background: var(--nano-bg-card, #111827);
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.12));
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.im-k {
  font-size: 0.66rem;
  color: var(--nano-text-muted, #94a3b8);
}

.im-v {
  font-size: 0.82rem;
  font-weight: 700;
}

.uncovered-box {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(250, 204, 21, 0.08);
  border: 1px solid rgba(250, 204, 21, 0.25);
  font-size: 0.72rem;
  line-height: 1.45;
  word-break: break-word;
}

.dep-sections {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dep-sec h4 {
  margin: 0 0 6px;
  font-size: 0.76rem;
  color: var(--nano-text-secondary, #cbd5e1);
}

.dep-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dep-chip {
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 0.7rem;
  border: 1px solid var(--nano-border-subtle, rgba(148, 163, 184, 0.2));
  background: var(--nano-bg-card, #111827);
  color: inherit;
  cursor: pointer;
  text-align: left;
  word-break: break-all;
}

.chip-up:hover { border-color: #38bdf8; color: #38bdf8; }
.chip-blast:hover { border-color: #f59e0b; color: #f59e0b; }

.empty-msg {
  font-size: 0.74rem;
  font-style: italic;
}

.source-wrap {
  min-width: 0;
}

.inspector-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  font-size: 0.82rem;
}

.empty-mark {
  font-size: 2.2rem;
  margin-bottom: 10px;
}
</style>
