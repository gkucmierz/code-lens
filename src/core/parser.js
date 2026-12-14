import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import { parse as parseVueSfc } from '@vue/compiler-sfc';
import { is } from '@gkucmierz/utils';

const HTML_BUILTIN_TAGS = new Set([
  'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio', 'b', 'base', 'bdi', 'bdo',
  'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'circle', 'cite', 'clippath',
  'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'defs', 'del', 'details', 'dfn',
  'dialog', 'div', 'dl', 'dt', 'ellipse', 'em', 'embed', 'fieldset', 'figcaption', 'figure',
  'footer', 'form', 'g', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr',
  'html', 'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'line',
  'lineargradient', 'link', 'main', 'map', 'mark', 'mask', 'menu', 'meta', 'meter', 'nav',
  'noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'path', 'pattern',
  'picture', 'polygon', 'polyline', 'pre', 'progress', 'q', 'radialgradient', 'rect', 'rp',
  'rt', 'ruby', 's', 'samp', 'script', 'search', 'section', 'select', 'slot', 'small', 'source',
  'span', 'stop', 'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td',
  'template', 'text', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track',
  'tspan', 'u', 'ul', 'use', 'var', 'video', 'wbr', 'component', 'transition', 'transition-group',
  'keep-alive', 'teleport', 'suspense', 'router-link', 'router-view', 'RouterLink', 'RouterView'
]);

const TEMPLATE_KEYWORDS = new Set([
  'true', 'false', 'null', 'undefined', 'in', 'of', 'new', 'return', 'if', 'else', 'for',
  'const', 'let', 'var', 'async', 'await', 'this', 'Math', 'Number', 'String', 'Boolean',
  'Array', 'Object', 'Date', 'JSON', 'Set', 'Map', 'console', '$event', '$emit', '$slots',
  '$attrs', '$route', '$router', 'encodeURIComponent', 'decodeURIComponent', 'parseInt',
  'parseFloat', 'isNaN', 'Infinity', 'NaN'
]);

const JS_TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

const BRANCH_NODE_TYPES = new Set([
  'IfStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'CatchClause',
  'ConditionalExpression'
]);

const NESTING_NODE_TYPES = new Set([
  'IfStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchStatement',
  'TryStatement'
]);

/**
 * Checks whether a relative POSIX file path belongs to a test suite.
 */
export function isTestFilePath(relativePath) {
  const norm = String(relativePath || '').split(path.sep).join('/');
  return JS_TEST_FILE_RE.test(norm);
}

/**
 * Extracts JS identifiers referenced in Vue template directives and interpolations.
 */
function extractTemplateIdentifiers(templateSource) {
  const refs = new Set();
  if (!templateSource) return [];

  const exprBuckets = [];
  // 1. Directives: @click="...", v-on:..., :prop="...", v-bind:..., v-if/else-if/show/model/for="..."
  const attrRe = /(?:@[a-zA-Z0-9._-]+|:[a-zA-Z0-9._-]+|v-[a-z-]+(?::[a-zA-Z0-9._-]+)?)(?:\.[a-zA-Z0-9_-]+)*\s*=\s*"([^"]*)"/g;
  for (const m of templateSource.matchAll(attrRe)) {
    if (m[1]) exprBuckets.push(m[1]);
  }
  const attrSingleRe = /(?:@[a-zA-Z0-9._-]+|:[a-zA-Z0-9._-]+|v-[a-z-]+(?::[a-zA-Z0-9._-]+)?)(?:\.[a-zA-Z0-9_-]+)*\s*=\s*'([^']*)'/g;
  for (const m of templateSource.matchAll(attrSingleRe)) {
    if (m[1]) exprBuckets.push(m[1]);
  }
  // 2. Mustache interpolations {{ expr }}
  const mustacheRe = /\{\{([\s\S]*?)\}\}/g;
  for (const m of templateSource.matchAll(mustacheRe)) {
    if (m[1]) exprBuckets.push(m[1]);
  }

  for (const expr of exprBuckets) {
    // Strip string literals inside expression so words inside quotes are not treated as identifiers
    const cleaned = expr.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, ' ');
    for (const m of cleaned.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
      const id = m[1];
      if (!TEMPLATE_KEYWORDS.has(id)) {
        refs.add(id);
      }
    }
  }
  return [...refs];
}

function collectTemplateUsage(tmpl) {
  const components = new Set();
  if (!tmpl) return { components: [], identifiers: [] };
  const tagMatches = tmpl.matchAll(/<([A-Z][a-zA-Z0-9_-]*|[a-z0-9]+-[a-z0-9-]+)(?=[\s/>])/g);
  for (const match of tagMatches) {
    const tag = match[1];
    if (tag && !HTML_BUILTIN_TAGS.has(tag) && !HTML_BUILTIN_TAGS.has(tag.toLowerCase())) {
      components.add(tag);
    }
  }
  return {
    components: [...components],
    identifiers: extractTemplateIdentifiers(tmpl)
  };
}

/**
 * Extracts script code, template component usages, template identifier references,
 * and scoped CSS hygiene signals from a Vue SFC via @vue/compiler-sfc.
 * @param {string} content - Raw .vue file content
 * @returns {{ scriptContent: string, templateComponents: string[], templateIdentifiers: string[], scriptLineOffset: number, hasScopedGlobal: boolean, scopedGlobalLines: number[] }}
 */
export function extractVueParts(content) {
  let templateComponents = [];
  let templateIdentifiers = [];
  let scriptContent = '';
  let scriptLineOffset = 0;
  const scopedGlobalLines = [];

  try {
    const { descriptor } = parseVueSfc(content, { ignoreEmpty: false });

    if (descriptor.template && descriptor.template.content) {
      const usage = collectTemplateUsage(descriptor.template.content);
      templateComponents = usage.components;
      templateIdentifiers = usage.identifiers;
    }

    // Combine <script> and <script setup> while preserving line numbers of the primary block
    const blocks = [];
    if (descriptor.script && descriptor.script.content) {
      blocks.push({ startLine: descriptor.script.loc.start.line, content: descriptor.script.content });
    }
    if (descriptor.scriptSetup && descriptor.scriptSetup.content) {
      blocks.push({ startLine: descriptor.scriptSetup.loc.start.line, content: descriptor.scriptSetup.content });
    }
    blocks.sort((a, b) => a.startLine - b.startLine);

    if (blocks.length > 0) {
      scriptLineOffset = Math.max(0, blocks[0].startLine - 1);
      let assembled = '';
      let currentLine = 1;
      for (const blk of blocks) {
        const padLines = Math.max(0, blk.startLine - currentLine);
        assembled += '\n'.repeat(padLines) + blk.content;
        currentLine = blk.startLine + (blk.content.match(/\n/g) || []).length;
      }
      scriptContent = assembled;
    }

    if (Array.isArray(descriptor.styles)) {
      for (const styleBlock of descriptor.styles) {
        if (styleBlock.scoped && styleBlock.content) {
          const baseLine = styleBlock.loc.start.line;
          styleBlock.content.split('\n').forEach((ln, idx) => {
            if (/:global\s*\(/.test(ln)) scopedGlobalLines.push(baseLine + idx);
          });
        }
      }
    }
  } catch {
    const templateMatch = content.match(/<template[\s\S]*?>([\s\S]*?)<\/template>/i);
    if (templateMatch && templateMatch[1]) {
      const usage = collectTemplateUsage(templateMatch[1]);
      templateComponents = usage.components;
      templateIdentifiers = usage.identifiers;
    }

    const scriptMatch = content.match(/<script[\s\S]*?>([\s\S]*?)<\/script>/i);
    if (scriptMatch && scriptMatch[1]) {
      const beforeScript = content.slice(0, scriptMatch.index + scriptMatch[0].indexOf(scriptMatch[1]));
      scriptLineOffset = (beforeScript.match(/\n/g) || []).length;
      scriptContent = '\n'.repeat(scriptLineOffset) + scriptMatch[1];
    }
  }

  return {
    scriptContent,
    templateComponents,
    templateIdentifiers,
    scriptLineOffset,
    hasScopedGlobal: scopedGlobalLines.length > 0,
    scopedGlobalLines
  };
}

/**
 * Counts code lines (excluding blank lines & single-line comments) and produces
 * normalized non-trivial lines for copy-paste duplicate detection.
 */
function analyzeLines(content) {
  const rawLines = String(content || '').split(/\r?\n/);
  let codeLoc = 0;
  let inBlockComment = false;
  const normalizedLines = [];

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i].trim();
    if (!line) continue;

    if (inBlockComment) {
      const endIdx = line.indexOf('*/');
      if (endIdx !== -1) {
        inBlockComment = false;
        line = line.slice(endIdx + 2).trim();
      } else {
        continue;
      }
    }

    if (line.startsWith('/*')) {
      const endIdx = line.indexOf('*/', 2);
      if (endIdx === -1) {
        inBlockComment = true;
        continue;
      }
      line = line.slice(endIdx + 2).trim();
    }

    if (!line || line.startsWith('//') || line.startsWith('*')) continue;
    codeLoc += 1;

    // Normalize line for structural duplicate matching (skip trivial braces/imports)
    if (!/^(?:import\s|export\s+\{?\s*$|[\]}();,]+$)/.test(line) && line.length >= 12) {
      const canonical = line
        .replace(/\/\/.*$/, '')
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '"STR"')
        .replace(/\b\d+(?:\.\d+)?\b/g, '0')
        .replace(/\s+/g, ' ')
        .trim();
      if (canonical.length >= 12) {
        normalizedLines.push({ line: i + 1, text: canonical });
      }
    }
  }

  return {
    totalLoc: rawLines.length,
    codeLoc,
    normalizedLines
  };
}

/**
 * Computes McCabe Cyclomatic Complexity and Max Nesting Depth for an AST function/block node.
 */
function measureFunctionComplexity(fnNode) {
  let cyclomatic = 1;
  let maxNesting = 0;

  const visit = (node, depth) => {
    if (!node || !is(node, 'object')) return;

    let nextDepth = depth;
    if (BRANCH_NODE_TYPES.has(node.type)) {
      cyclomatic += 1;
    } else if (node.type === 'SwitchCase' && node.test !== null) {
      cyclomatic += 1;
    } else if (node.type === 'LogicalExpression' && (node.operator === '&&' || node.operator === '||' || node.operator === '??')) {
      cyclomatic += 1;
    }

    if (NESTING_NODE_TYPES.has(node.type)) {
      nextDepth = depth + 1;
      if (nextDepth > maxNesting) maxNesting = nextDepth;
    }

    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
      const child = node[key];
      if (!child) continue;
      // Do not inflate nesting depth for flat `else if (...)` chains
      const childDepth = (node.type === 'IfStatement' && key === 'alternate' && child.type === 'IfStatement')
        ? depth
        : nextDepth;
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && is(item.type, 'string')) {
            if (item !== fnNode && (item.type === 'FunctionDeclaration' || item.type === 'FunctionExpression' || item.type === 'ArrowFunctionExpression')) {
              continue;
            }
            visit(item, childDepth);
          }
        }
      } else if (is(child.type, 'string')) {
        if (child !== fnNode && (child.type === 'FunctionDeclaration' || child.type === 'FunctionExpression' || child.type === 'ArrowFunctionExpression')) {
          continue;
        }
        visit(child, childDepth);
      }
    }
  };

  visit(fnNode.body || fnNode, 0);
  return {
    cyclomatic,
    maxNesting,
    paramCount: Array.isArray(fnNode.params) ? fnNode.params.length : 0
  };
}

/**
 * Determines whether an Identifier node is a true value/symbol reference
 * rather than a declaration name, property key, parameter name, or import/export specifier.
 */
function isValueReferenceIdentifier(node, ancestors) {
  if (ancestors.length < 2) return false;
  const parent = ancestors[ancestors.length - 2];
  if (!parent) return false;

  switch (parent.type) {
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ClassDeclaration':
    case 'ClassExpression':
      if (parent.id === node) return false;
      if (Array.isArray(parent.params) && parent.params.includes(node)) return false;
      return true;
    case 'ArrowFunctionExpression':
      if (Array.isArray(parent.params) && parent.params.includes(node)) return false;
      return true;
    case 'VariableDeclarator':
      return parent.id !== node;
    case 'Property':
      if (parent.key === node && !parent.computed && !parent.shorthand) return false;
      // Check if inside destructuring pattern (ObjectPattern)
      if (ancestors.length >= 3 && ancestors[ancestors.length - 3]?.type === 'ObjectPattern') return false;
      return true;
    case 'MemberExpression':
      return parent.property !== node || parent.computed;
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return parent.key !== node || parent.computed;
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'ExportSpecifier':
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'RestElement':
    case 'ArrayPattern':
    case 'ObjectPattern':
      return false;
    case 'AssignmentPattern':
      return parent.left !== node;
    case 'CatchClause':
      return parent.param !== node;
    case 'CallExpression':
      // Direct callee is already captured in CallExpression visitor
      return parent.callee !== node;
    case 'NewExpression':
      return parent.callee !== node;
    default:
      return true;
  }
}

/**
 * Finds the nearest enclosing function/method/component symbol ID from an AST ancestor chain.
 */
function resolveEnclosingCaller(ancestors, relativePath, isVue) {
  for (let i = ancestors.length - 2; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'FunctionDeclaration' && anc.id) {
      return `${relativePath}::${anc.id.name}`;
    }
    if (
      anc.type === 'VariableDeclarator' &&
      anc.id &&
      anc.id.type === 'Identifier' &&
      anc.init &&
      (anc.init.type === 'ArrowFunctionExpression' || anc.init.type === 'FunctionExpression')
    ) {
      return `${relativePath}::${anc.id.name}`;
    }
    if (anc.type === 'MethodDefinition' && anc.key && anc.key.type === 'Identifier') {
      // Find enclosing ClassDeclaration if present
      for (let j = i - 1; j >= 0; j--) {
        if (ancestors[j].type === 'ClassDeclaration' && ancestors[j].id) {
          return `${relativePath}::${ancestors[j].id.name}.${anc.key.name}`;
        }
      }
      return `${relativePath}::${anc.key.name}`;
    }
  }
  return isVue ? `${relativePath}::[Component]` : `${relativePath}::[ModuleBody]`;
}

/**
 * Parses a single file and extracts declared symbols, calls, value references,
 * imports, re-exports, AST complexity metrics, hygiene issues, and duplicate fingerprints.
 * @param {string} filePath - Absolute file path
 * @param {string} relativePath - Path relative to scan root (POSIX slashes)
 * @returns {object} Parsed file metadata
 */
export function parseFileSymbols(filePath, relativePath) {
  const normRel = String(relativePath || '').split(path.sep).join('/');
  const content = fs.readFileSync(filePath, 'utf-8');
  const isVue = filePath.endsWith('.vue');
  const isTest = isTestFilePath(normRel);
  const lineStats = analyzeLines(content);

  let codeToParse = content;
  let templateComponents = [];
  let templateIdentifiers = [];
  let scopedGlobalLines = [];

  if (isVue) {
    const parts = extractVueParts(content);
    codeToParse = parts.scriptContent;
    templateComponents = parts.templateComponents;
    templateIdentifiers = parts.templateIdentifiers;
    scopedGlobalLines = parts.scopedGlobalLines || [];
  }

  const result = {
    file: normRel,
    fullPath: filePath,
    isVue,
    isTest,
    loc: lineStats.totalLoc,
    codeLoc: lineStats.codeLoc,
    normalizedLines: lineStats.normalizedLines,
    symbols: [],         // { id, name, type, line, endLine, col, loc, cyclomatic, maxNesting, paramCount, isExported }
    calls: [],           // { caller, callee, line, col, kind: 'call'|'new'|'ref' }
    imports: [],         // { specifier, imported, source, isDefault, isNamespace, isSideEffect, isDynamic, line }
    exports: [],         // { name, localName, source, isReexport, isExportAll, line }
    templateComponents,
    templateIdentifiers,
    hygieneIssues: [],   // { rule, severity, file, line, message }
    complexity: {
      totalCyclomatic: 1,
      maxCyclomatic: 1,
      avgCyclomatic: 1,
      maxNesting: 0,
      functionCount: 0
    }
  };

  if (scopedGlobalLines.length > 0) {
    for (const ln of scopedGlobalLines) {
      result.hygieneIssues.push({
        rule: 'scoped-global',
        severity: 'warn',
        file: normRel,
        line: ln,
        message: 'Użyto :global(...) wewnątrz <style scoped>'
      });
    }
  }

  if (!isTest && lineStats.codeLoc > 600) {
    result.hygieneIssues.push({
      rule: 'god-file',
      severity: 'warn',
      file: normRel,
      line: 1,
      message: `Plik przekracza 600 linii kodu (${lineStats.codeLoc} LOC) — kandydat do podziału`
    });
  }

  if (isVue) {
    const componentName = path.basename(filePath, '.vue');
    result.symbols.push({
      id: `${normRel}::[Component]`,
      name: componentName,
      type: 'component',
      line: 1,
      endLine: lineStats.totalLoc,
      col: 1,
      loc: lineStats.codeLoc,
      cyclomatic: 1,
      maxNesting: 0,
      paramCount: 0,
      isExported: true
    });
  }

  if (!codeToParse.trim()) {
    return result;
  }

  let ast = null;
  try {
    ast = acorn.parse(codeToParse, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      allowHashBang: true
    });
  } catch (err) {
    result.parseError = err.message;
    return result;
  }

  const seenSymbolIds = new Set(result.symbols.map((s) => s.id));
  const addSymbol = (sym) => {
    if (seenSymbolIds.has(sym.id)) return;
    seenSymbolIds.add(sym.id);
    result.symbols.push(sym);
  };

  const isCliOrScript = /^(?:bin|scripts)\//.test(normRel);

  const registerFunctionSymbol = (name, loc, fnAstNode) => {
    const startLine = loc.start.line;
    const endLine = loc.end.line;
    const fnLoc = Math.max(1, endLine - startLine + 1);
    const metrics = measureFunctionComplexity(fnAstNode);

    addSymbol({
      id: `${normRel}::${name}`,
      name,
      type: 'function',
      line: startLine,
      endLine,
      col: loc.start.column,
      loc: fnLoc,
      ...metrics,
      isExported: false
    });

    if (!isTest && (fnLoc > 140 || metrics.cyclomatic > 22 || metrics.maxNesting > 5)) {
      result.hygieneIssues.push({
        rule: 'god-function',
        severity: metrics.cyclomatic > 35 || fnLoc > 260 ? 'warn' : 'info',
        file: normRel,
        line: startLine,
        message: `Funkcja ${name} ma wysoką złożoność (McCabe=${metrics.cyclomatic}, nesting=${metrics.maxNesting}, ${fnLoc} LOC)`
      });
    }
  };

  // Pass 1: Declarations, Imports, Exports, Complexity & Hygiene
  walk.ancestor(ast, {
    ImportDeclaration(node) {
      const source = node.source.value;
      const line = node.loc?.start?.line || 1;
      if (!node.specifiers || node.specifiers.length === 0) {
        result.imports.push({ specifier: null, source, isSideEffect: true, line });
        return;
      }
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          result.imports.push({ specifier: spec.local.name, source, isDefault: true, line });
        } else if (spec.type === 'ImportSpecifier') {
          result.imports.push({
            specifier: spec.local.name,
            imported: spec.imported.name,
            source,
            isDefault: false,
            line
          });
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          result.imports.push({ specifier: spec.local.name, source, isNamespace: true, line });
        }
      }
    },

    ImportExpression(node) {
      if (node.source && node.source.type === 'Literal' && is(node.source.value, 'string')) {
        result.imports.push({
          specifier: null,
          source: node.source.value,
          isDynamic: true,
          line: node.loc?.start?.line || 1
        });
      }
    },

    ExportNamedDeclaration(node) {
      const line = node.loc?.start?.line || 1;
      const reexportSource = node.source ? node.source.value : null;

      if (reexportSource) {
        for (const spec of node.specifiers || []) {
          result.exports.push({
            name: spec.exported.name,
            localName: spec.local.name,
            source: reexportSource,
            isReexport: true,
            line
          });
        }
        return;
      }

      if (node.declaration) {
        if (node.declaration.type === 'FunctionDeclaration' && node.declaration.id) {
          result.exports.push({ name: node.declaration.id.name, localName: node.declaration.id.name, line });
        } else if (node.declaration.type === 'ClassDeclaration' && node.declaration.id) {
          result.exports.push({ name: node.declaration.id.name, localName: node.declaration.id.name, line });
        } else if (node.declaration.type === 'VariableDeclaration') {
          for (const decl of node.declaration.declarations) {
            if (decl.id && decl.id.type === 'Identifier') {
              result.exports.push({ name: decl.id.name, localName: decl.id.name, line });
            }
          }
        }
      }
      if (node.specifiers) {
        for (const spec of node.specifiers) {
          result.exports.push({ name: spec.exported.name, localName: spec.local.name, line });
        }
      }
    },

    ExportAllDeclaration(node) {
      if (node.source && is(node.source.value, 'string')) {
        result.exports.push({
          name: node.exported ? node.exported.name : '*',
          localName: '*',
          source: node.source.value,
          isReexport: true,
          isExportAll: true,
          line: node.loc?.start?.line || 1
        });
      }
    },

    ExportDefaultDeclaration(node) {
      const name = (node.declaration && node.declaration.id && node.declaration.id.name)
        ? node.declaration.id.name
        : (node.declaration && node.declaration.type === 'Identifier' ? node.declaration.name : 'default');
      result.exports.push({
        name: 'default',
        localName: name,
        line: node.loc?.start?.line || 1
      });
    },

    FunctionDeclaration(node) {
      const name = node.id ? node.id.name : '<anonymous>';
      registerFunctionSymbol(name, node.loc, node);
    },

    ClassDeclaration(node) {
      const name = node.id ? node.id.name : '<anonymous_class>';
      const startLine = node.loc.start.line;
      const endLine = node.loc.end.line;
      addSymbol({
        id: `${normRel}::${name}`,
        name,
        type: 'class',
        line: startLine,
        endLine,
        col: node.loc.start.column,
        loc: Math.max(1, endLine - startLine + 1),
        cyclomatic: 1,
        maxNesting: 0,
        paramCount: 0,
        isExported: false
      });
    },

    MethodDefinition(node, state, ancestors) {
      if (!node.key || node.key.type !== 'Identifier') return;
      const methodName = node.key.name;
      let className = '';
      for (let i = ancestors.length - 2; i >= 0; i--) {
        if (ancestors[i].type === 'ClassDeclaration' && ancestors[i].id) {
          className = ancestors[i].id.name;
          break;
        }
      }
      const qualified = className ? `${className}.${methodName}` : methodName;
      const startLine = node.loc.start.line;
      const endLine = node.loc.end.line;
      const fnLoc = Math.max(1, endLine - startLine + 1);
      const metrics = node.value ? measureFunctionComplexity(node.value) : { cyclomatic: 1, maxNesting: 0, paramCount: 0 };

      addSymbol({
        id: `${normRel}::${qualified}`,
        name: qualified,
        shortName: methodName,
        ownerClass: className || null,
        type: 'method',
        line: startLine,
        endLine,
        col: node.loc.start.column,
        loc: fnLoc,
        ...metrics,
        isExported: false
      });
    },

    VariableDeclarator(node) {
      if (node.id && node.id.type === 'Identifier' && node.init) {
        const isFn = node.init.type === 'ArrowFunctionExpression' || node.init.type === 'FunctionExpression';
        if (isFn) {
          registerFunctionSymbol(node.id.name, node.loc, node.init);
        }
      }
    },

    UnaryExpression(node) {
      if (node.operator === 'typeof' && !isTest) {
        result.hygieneIssues.push({
          rule: 'raw-typeof',
          severity: 'warn',
          file: normRel,
          line: node.loc?.start?.line || 1,
          message: 'Użyto surowego operatora typeof (zalecane is/of z @gkucmierz/utils)'
        });
      }
    }
  });

  // Mark exported symbols
  const exportedNames = new Set(result.exports.filter((e) => !e.isReexport).map((e) => e.localName));
  for (const sym of result.symbols) {
    if (exportedNames.has(sym.name) || (sym.ownerClass && exportedNames.has(sym.ownerClass))) {
      sym.isExported = true;
    }
  }

  // Aggregate file complexity metrics
  const fnSymbols = result.symbols.filter((s) => s.type === 'function' || s.type === 'method');
  if (fnSymbols.length > 0) {
    const sumCyc = fnSymbols.reduce((acc, s) => acc + (s.cyclomatic || 1), 0);
    const maxCyc = fnSymbols.reduce((acc, s) => Math.max(acc, s.cyclomatic || 1), 1);
    const maxNest = fnSymbols.reduce((acc, s) => Math.max(acc, s.maxNesting || 0), 0);
    result.complexity = {
      totalCyclomatic: sumCyc,
      maxCyclomatic: maxCyc,
      avgCyclomatic: Math.round((sumCyc / fnSymbols.length) * 10) / 10,
      maxNesting: maxNest,
      functionCount: fnSymbols.length
    };
  } else {
    const fileCyc = measureFunctionComplexity(ast);
    result.complexity = {
      totalCyclomatic: fileCyc.cyclomatic,
      maxCyclomatic: fileCyc.cyclomatic,
      avgCyclomatic: fileCyc.cyclomatic,
      maxNesting: fileCyc.maxNesting,
      functionCount: 0
    };
  }

  // Pass 2: Calls, NewExpressions, Value/Callback Identifier References & Runtime Hygiene
  const seenCalls = new Set();
  const recordCall = (caller, callee, line, col, kind) => {
    const key = `${caller}|${callee}|${line}|${kind}`;
    if (seenCalls.has(key)) return;
    seenCalls.add(key);
    result.calls.push({ caller, callee, line, col, kind });
  };

  walk.ancestor(ast, {
    CallExpression(node, state, ancestors) {
      let calleeName = null;
      if (node.callee.type === 'Identifier') {
        calleeName = node.callee.name;
        if (!isTest && (calleeName === 'alert' || calleeName === 'confirm' || calleeName === 'prompt')) {
          result.hygieneIssues.push({
            rule: 'native-dialog',
            severity: 'error',
            file: normRel,
            line: node.loc.start.line,
            message: `Wywołanie natywnego okna ${calleeName}() (użyj NanoModal / NanoDialog)`
          });
        }
      } else if (node.callee.type === 'MemberExpression') {
        if (node.callee.property && node.callee.property.type === 'Identifier') {
          const obj = node.callee.object.type === 'ThisExpression'
            ? 'this'
            : (node.callee.object.name || null);
          if (obj) {
            calleeName = `${obj}.${node.callee.property.name}`;
            if (!isTest && !isCliOrScript && obj === 'console' && node.callee.property.name === 'log') {
              result.hygieneIssues.push({
                rule: 'console-debug',
                severity: 'info',
                file: normRel,
                line: node.loc.start.line,
                message: 'Pozostawione console.log() w kodzie produkcyjnym'
              });
            }
          }
        }
      }

      if (!calleeName) return;
      const caller = resolveEnclosingCaller(ancestors, normRel, isVue);
      recordCall(caller, calleeName, node.loc.start.line, node.loc.start.column, 'call');
    },

    NewExpression(node, state, ancestors) {
      let calleeName = null;
      if (node.callee.type === 'Identifier') {
        calleeName = node.callee.name;
      } else if (
        node.callee.type === 'MemberExpression' &&
        node.callee.object.name &&
        node.callee.property.type === 'Identifier'
      ) {
        calleeName = `${node.callee.object.name}.${node.callee.property.name}`;
      }
      if (!calleeName) return;
      const caller = resolveEnclosingCaller(ancestors, normRel, isVue);
      recordCall(caller, calleeName, node.loc.start.line, node.loc.start.column, 'new');
    },

    Identifier(node, state, ancestors) {
      if (!isValueReferenceIdentifier(node, ancestors)) return;
      const caller = resolveEnclosingCaller(ancestors, normRel, isVue);
      recordCall(caller, node.name, node.loc.start.line, node.loc.start.column, 'ref');
    }
  });

  return result;
}

const DEFAULT_EXCLUDES = [
  'node_modules',
  'dist',
  'dist-app',
  'dist-ssg',
  '.git',
  '.vite',
  '.vitepress',
  'coverage',
  'build',
  'target',
  'vendor-tarballs'
];

/**
 * Recursively scans directory for .js, .mjs, .cjs, .vue files.
 * @param {string} dir - Directory path to scan
 * @param {string[]} excludes - Directory names to skip
 * @returns {string[]} List of matching absolute file paths (sorted deterministically)
 */
export function scanDirectoryFiles(dir, excludes = DEFAULT_EXCLUDES) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || excludes.includes(entry.name)) continue;

    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...scanDirectoryFiles(fullPath, excludes));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (['.js', '.mjs', '.cjs', '.vue'].includes(ext)) {
        results.push(fullPath);
      }
    }
  }

  return results.sort((a, b) => a.localeCompare(b));
}
