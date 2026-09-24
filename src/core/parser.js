import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

/**
 * Extracts script code and template component usages from a Vue SFC
 * @param {string} content - Raw .vue file content
 * @returns {{ scriptContent: string, templateComponents: string[], scriptLineOffset: number }}
 */
export function extractVueParts(content) {
  const templateComponents = [];
  let scriptContent = '';
  let scriptLineOffset = 0;

  // 1. Extract template components
  const templateMatch = content.match(/<template[\s\S]*?>([\s\S]*?)<\/template>/i);
  if (templateMatch && templateMatch[1]) {
    const tmpl = templateMatch[1];
    // Find custom tags like <MyComponent, <my-component
    const tagMatches = tmpl.matchAll(/<([A-Z][a-zA-Z0-9_-]+|[a-z0-9]+-[a-z0-9-]+)[\s\/>]/g);
    for (const match of tagMatches) {
      if (match[1] && !['div', 'span', 'button', 'input', 'img', 'template', 'svg', 'path', 'header', 'footer', 'main', 'section', 'article', 'aside', 'nav', 'ul', 'ol', 'li', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr', 'td', 'th', 'thead', 'tbody'].includes(match[1].toLowerCase())) {
        templateComponents.push(match[1]);
      }
    }
  }

  // 2. Extract script or script setup
  const scriptMatch = content.match(/<script[\s\S]*?>([\s\S]*?)<\/script>/i);
  if (scriptMatch && scriptMatch[1]) {
    const beforeScript = content.slice(0, scriptMatch.index + scriptMatch[0].indexOf(scriptMatch[1]));
    scriptLineOffset = (beforeScript.match(/\n/g) || []).length;
    scriptContent = '\n'.repeat(scriptLineOffset) + scriptMatch[1];
  }

  return {
    scriptContent,
    templateComponents: [...new Set(templateComponents)],
    scriptLineOffset
  };
}

/**
 * Parses a single file and extracts declared symbols, calls, and imports
 * @param {string} filePath - Absolute file path
 * @param {string} relativePath - Path relative to scan root
 * @returns {object} Parsed file metadata
 */
export function parseFileSymbols(filePath, relativePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const isVue = filePath.endsWith('.vue');

  let codeToParse = content;
  let templateComponents = [];

  if (isVue) {
    const parts = extractVueParts(content);
    codeToParse = parts.scriptContent;
    templateComponents = parts.templateComponents;
  }

  const result = {
    file: relativePath,
    fullPath: filePath,
    isVue,
    symbols: [], // { id, name, type: 'function'|'class'|'component'|'variable', line, col, isExported }
    calls: [],   // { callerName, calleeName, line, col }
    imports: [], // { specifier, source, isDefault }
    exports: [], // { name, localName }
    templateComponents
  };

  if (isVue) {
    const componentName = path.basename(filePath, '.vue');
    result.symbols.push({
      id: `${relativePath}::[Component]`,
      name: componentName,
      type: 'component',
      line: 1,
      col: 1,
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
      locations: true
    });
  } catch (err) {
    result.parseError = err.message;
    return result;
  }

  // Stack of current function scope to associate nested calls with their enclosing caller
  const scopeStack = [];
  if (isVue) {
    scopeStack.push(`${relativePath}::[Component]`);
  }

  walk.ancestor(ast, {
    ImportDeclaration(node) {
      const source = node.source.value;
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportDefaultSpecifier') {
          result.imports.push({ specifier: spec.local.name, source, isDefault: true });
        } else if (spec.type === 'ImportSpecifier') {
          result.imports.push({ specifier: spec.local.name, imported: spec.imported.name, source, isDefault: false });
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          result.imports.push({ specifier: spec.local.name, source, isNamespace: true });
        }
      }
    },

    ExportNamedDeclaration(node) {
      if (node.declaration) {
        if (node.declaration.type === 'FunctionDeclaration' && node.declaration.id) {
          result.exports.push({ name: node.declaration.id.name, localName: node.declaration.id.name });
        } else if (node.declaration.type === 'VariableDeclaration') {
          for (const decl of node.declaration.declarations) {
            if (decl.id && decl.id.type === 'Identifier') {
              result.exports.push({ name: decl.id.name, localName: decl.id.name });
            }
          }
        }
      }
      if (node.specifiers) {
        for (const spec of node.specifiers) {
          result.exports.push({ name: spec.exported.name, localName: spec.local.name });
        }
      }
    },

    ExportDefaultDeclaration(node) {
      const name = (node.declaration && node.declaration.id && node.declaration.id.name) ? node.declaration.id.name : 'default';
      result.exports.push({ name: 'default', localName: name });
    },

    FunctionDeclaration(node) {
      const name = node.id ? node.id.name : '<anonymous>';
      const symbolId = `${relativePath}::${name}`;
      result.symbols.push({
        id: symbolId,
        name,
        type: 'function',
        line: node.loc.start.line,
        col: node.loc.start.column,
        isExported: false
      });
    },

    ClassDeclaration(node) {
      const name = node.id ? node.id.name : '<anonymous_class>';
      const symbolId = `${relativePath}::${name}`;
      result.symbols.push({
        id: symbolId,
        name,
        type: 'class',
        line: node.loc.start.line,
        col: node.loc.start.column,
        isExported: false
      });
    },

    VariableDeclarator(node) {
      if (node.id && node.id.type === 'Identifier') {
        const isFn = node.init && (node.init.type === 'ArrowFunctionExpression' || node.init.type === 'FunctionExpression');
        if (isFn) {
          const name = node.id.name;
          const symbolId = `${relativePath}::${name}`;
          result.symbols.push({
            id: symbolId,
            name,
            type: 'function',
            line: node.loc.start.line,
            col: node.loc.start.column,
            isExported: false
          });
        }
      }
    }
  });

  // Mark exported symbols
  const exportedNames = new Set(result.exports.map(e => e.localName));
  for (const sym of result.symbols) {
    if (exportedNames.has(sym.name)) {
      sym.isExported = true;
    }
  }

  // Walk calls and match caller scope
  walk.ancestor(ast, {
    CallExpression(node, state, ancestors) {
      let calleeName = null;
      if (node.callee.type === 'Identifier') {
        calleeName = node.callee.name;
      } else if (node.callee.type === 'MemberExpression') {
        if (node.callee.property && node.callee.property.type === 'Identifier') {
          const obj = node.callee.object.name || 'this';
          calleeName = `${obj}.${node.callee.property.name}`;
        }
      }

      if (!calleeName) return;

      // Find nearest enclosing function / component ancestor
      let callerName = isVue ? `${relativePath}::[Component]` : `${relativePath}::[ModuleBody]`;
      for (let i = ancestors.length - 2; i >= 0; i--) {
        const anc = ancestors[i];
        if (anc.type === 'FunctionDeclaration' && anc.id) {
          callerName = `${relativePath}::${anc.id.name}`;
          break;
        }
        if (anc.type === 'VariableDeclarator' && anc.id && (anc.init?.type === 'ArrowFunctionExpression' || anc.init?.type === 'FunctionExpression')) {
          callerName = `${relativePath}::${anc.id.name}`;
          break;
        }
        if (anc.type === 'MethodDefinition' && anc.key) {
          callerName = `${relativePath}::${anc.key.name}`;
          break;
        }
      }

      result.calls.push({
        caller: callerName,
        callee: calleeName,
        line: node.loc.start.line,
        col: node.loc.start.column
      });
    }
  });

  return result;
}

/**
 * Recursively scans directory for .js, .mjs, .vue files
 * @param {string} dir - Directory path to scan
 * @param {string[]} excludes - Directory names to skip
 * @returns {string[]} List of matching absolute file paths
 */
export function scanDirectoryFiles(dir, excludes = ['node_modules', 'dist', '.git', 'coverage']) {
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
      if (['.js', '.mjs', '.vue'].includes(ext)) {
        results.push(fullPath);
      }
    }
  }

  return results;
}
