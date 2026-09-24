# Code Lens 🔍

> **Architectural Call Graph, Cycle Detection & Dead Code Explorer** dla Vue 3 i nowoczesnych modułów ES.

---

## 1. Dlaczego Code Lens?

Standardowe narzędzia analizy zależności (`depcruise`, `madge`) operują wyłącznie na poziomie całych plików i modułów npm. Nie odpowiadają na pytania:
- **Która funkcja dokładnie wywołuje którą?**
- **Czy w logice biznesowej istnieją cykle wzajemnych wywołań?**
- **Które funkcje, metody i composables są rzeczywiście martwym kodem** (nigdy nieosiągalnym z punktów wejściowych aplikacji)?

Code Lens rozwiązuje ten problem, analizując bezpośrednio drzewo AST kodu źródłowego oraz szablony Vue 3 (`<script setup>` + `<template>`).

---

## 2. Architektura

1. **AST Parser (`src/core/parser.js`):**
   - Obsługuje pliki JavaScript (`.js`, `.mjs`) oraz komponenty Vue (`.vue`).
   - Ekstrahuje funkcje, klasy, metody, eksporty, importy oraz odwołania do komponentów z szablonów `<template>`.
2. **Call Graph Builder (`src/core/graph.js`):**
   - Tworzy skierowany graf wywołań (`CallGraph`), łącząc deklaracje z wywołaniami wewnątrz plików oraz w poprzek importów.
3. **Graph Analyzer (`src/core/analyzer.js`):**
   - **Wykrywanie cykli (`detectCycles`):** Algorytm DFS z 3-stanowym kolorowaniem węzłów (biały, szary, czarny).
   - **Wykrywanie martwego kodu (`detectDeadCode`):** Analiza osiągalności (Reachability Analysis) od punktów wejścia (`main.js`, `router`, serwer). Wszystkie symbole nieosiągalne lub z indegree = 0 są flagowane jako martwy kod.
   - **Metryki architektoniczne (`computeMetrics`):** In-degree, out-degree, najczęściej wywoływane węzły.
4. **Interfejs UI (`src/App.vue`):**
   - Interaktywny eksplorator wywołań z wyszukiwarką symboli.
   - Zakładki dedykowane: *Graf Wywołań*, *Martwy Kod*, *Wykryte Cykle*, *Metryki*.
   - Port przydzielany automatycznie przez `@gkucmierz/dport`.

---

## 3. Uruchomienie

### Instalacja zależności:
```bash
cd code-lens
npm install
```

### Tryb CLI (szybki skan w terminalu):
```bash
# Analiza dowolnego katalogu:
node bin/codelens.js /sciezka/do/projektu/src

# Lub po npm link / zainstalowaniu globalnym:
codelens /sciezka/do/projektu/src
# lub ultra-szybki uniksowy alias:
clens /sciezka/do/projektu/src
```

### Tryb Web UI (interaktywny eksplorator w przeglądarce):
```bash
npm run dev
```
Aplikacja uruchomi się na deterministycznym porcie przypisanym przez `dport` i natychmiast załaduje wyniki skanu.
