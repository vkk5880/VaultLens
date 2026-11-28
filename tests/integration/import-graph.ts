import ts from 'typescript';
import { dirname, relative, resolve } from 'node:path';
import { createRequire, isBuiltin } from 'node:module';

export type Edge = { from: string; to: string; typeOnly: boolean };
const root = process.cwd();
const rel = (file: string) => relative(root, file).replaceAll('\\', '/');
export function readImportGraph() {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error('Cannot read TypeScript configuration');
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length) throw new Error('Invalid TypeScript configuration');
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();
  const edges: Edge[] = [];
  const problems: string[] = [];
  for (const source of program.getSourceFiles()) {
    const from = rel(source.fileName);
    if (!from.startsWith('src/') || source.isDeclarationFile) continue;
    const req = createRequire(source.fileName);
    function add(node: ts.Node | undefined, typeOnly = false) {
      if (!node || !ts.isStringLiteralLike(node)) {
        problems.push(from + ': unanalyzable module reference');
        return;
      }
      const name = node.text;
      if (isBuiltin(name)) {
        if (from !== 'src/sw/build-plugin.ts') problems.push(from + ': Node module in browser source');
        edges.push({ from, to: name, typeOnly });
        return;
      }
      if (name.endsWith('?url')) {
        const clean = name.slice(0, -4);
        if (clean.startsWith('./') || clean.startsWith('../')) {
          const asset = resolve(dirname(source.fileName), clean);
          if (ts.sys.fileExists(asset)) {
            edges.push({ from, to: rel(asset), typeOnly });
            return;
          }
        } else if (clean && !clean.startsWith('/') && !clean.split('/').includes('..')) {
          try {
            const target = req.resolve(clean);
            if (ts.sys.fileExists(target)) {
              edges.push({ from, to: clean, typeOnly });
              return;
            }
          } catch { /* fall through to unresolved */ }
        }
        problems.push(from + ': unresolved ' + name);
        edges.push({ from, to: clean || name, typeOnly });
        return;
      }
      if (name.startsWith('./') || name.startsWith('../')) {
        const asset = resolve(dirname(source.fileName), name);
        if (/\.css$/.test(name) && rel(asset).startsWith('src/') && ts.sys.fileExists(asset)) {
          edges.push({ from, to: rel(asset), typeOnly });
          return;
        }
      }
      const resolved = ts.resolveModuleName(name, source.fileName, parsed.options, ts.sys).resolvedModule;
      const to = resolved && !resolved.isExternalLibraryImport ? rel(resolved.resolvedFileName) : name;
      if (!resolved) problems.push(from + ': unresolved ' + name);
      edges.push({ from, to, typeOnly });
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const typeOnly = clause?.isTypeOnly === true || (!!clause && !clause.name && !!named &&
          ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(element => element.isTypeOnly));
        add(node.moduleSpecifier, typeOnly);
      }
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
        const named = node.exportClause;
        add(node.moduleSpecifier, node.isTypeOnly || (!!named && ts.isNamedExports(named) &&
          named.elements.length > 0 && named.elements.every(element => element.isTypeOnly)));
      }
      else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, node.isTypeOnly);
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0]);
      else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Worker') {
        const arg = node.arguments?.[0];
        if (arg && ts.isNewExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'URL') add(arg.arguments?.[0]);
        else if (arg && ts.isIdentifier(arg)) {
          const decl = checker.getSymbolAtLocation(arg)?.declarations?.[0];
          if (decl && ts.isImportClause(decl) && ts.isImportDeclaration(decl.parent) &&
            ts.isStringLiteralLike(decl.parent.moduleSpecifier) && decl.parent.moduleSpecifier.text.endsWith('?url')) {
            add(decl.parent.moduleSpecifier);
          } else add(arg);
        }
        else add(arg);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return { edges, problems };
}

export function cycles(edges: readonly Edge[]): string[] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) if (!edge.typeOnly && edge.to.startsWith('src/')) {
    const targets = adjacency.get(edge.from) ?? [];
    targets.push(edge.to); adjacency.set(edge.from, targets);
  }
  const active = new Set<string>(), done = new Set<string>(), failures: string[] = [];
  function visit(node: string, path: string[]) {
    if (active.has(node)) { failures.push([...path, node].join(' -> ')); return; }
    if (done.has(node)) return;
    active.add(node);
    for (const next of adjacency.get(node) ?? []) visit(next, [...path, node]);
    active.delete(node); done.add(node);
  }
  for (const node of adjacency.keys()) visit(node, []);
  return failures;
}

/** Traverse runtime edges through barrels and helpers, stopping only at explicit reviewed facades. */
export function forbiddenPaths(edges: readonly Edge[], roots: (path: string) => boolean,
  forbidden: (path: string) => boolean, boundary: (path: string) => boolean): string[] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.typeOnly) continue;
    const targets = adjacency.get(edge.from) ?? [];
    targets.push(edge.to);
    adjacency.set(edge.from, targets);
  }
  const failures: string[] = [];
  for (const root of adjacency.keys()) {
    if (!roots(root)) continue;
    const visited = new Set<string>([root]), queue: string[][] = [[root]];
    for (let i = 0; i < queue.length; i++) {
      const path = queue[i]!;
      for (const next of adjacency.get(path[path.length - 1]!) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        const chain = [...path, next];
        if (forbidden(next)) { failures.push(chain.join(' -> ')); continue; }
        if (next.startsWith('src/') && !boundary(next)) queue.push(chain);
      }
    }
  }
  return failures;
}
