import ts from 'typescript';
import { relative, resolve } from 'node:path';

type Edge = { from: string; to: string; typeOnly: boolean };
const root = process.cwd();
const rel = (file: string) => relative(root, file).replaceAll('\\', '/');
export function readImportGraph() {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error('Cannot read TypeScript configuration');
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length) throw new Error('Invalid TypeScript configuration');
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const edges: Edge[] = [];
  const problems: string[] = [];
  for (const source of program.getSourceFiles()) {
    const from = rel(source.fileName);
    if (!from.startsWith('src/') || source.isDeclarationFile) continue;
    function add(node: ts.Node | undefined, typeOnly = false) {
      if (!node || !ts.isStringLiteralLike(node)) {
        problems.push(from + ': unanalyzable module reference');
        return;
      }
      const name = node.text;
      const resolved = ts.resolveModuleName(name, source.fileName, parsed.options, ts.sys).resolvedModule;
      const to = resolved && !resolved.isExternalLibraryImport ? rel(resolved.resolvedFileName) : name;
      if (!resolved) problems.push(from + ': unresolved ' + name);
      edges.push({ from, to, typeOnly });
    }
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, node.importClause?.isTypeOnly ?? false);
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier, node.isTypeOnly);
      else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, node.isTypeOnly);
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0]);
      else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Worker') {
        const arg = node.arguments?.[0];
        if (arg && ts.isNewExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'URL') add(arg.arguments?.[0]);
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
