import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import path from 'node:path';
import ts from 'typescript';

const root = new URL('../../../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const rules = {
  domain: [],
  contracts: ['domain'],
  application: ['domain'],
  infrastructure: ['domain', 'application'],
  validation: ['domain'],
  'api-client': [],
  ui: [],
  vendor: ['api-client', 'ui', 'domain', 'contracts'],
  storefront: ['api-client', 'ui', 'domain', 'contracts'],
  api: ['domain', 'application', 'contracts', 'validation', 'infrastructure'],
  worker: ['domain', 'application', 'infrastructure'],
};
const workspaces = Object.fromEntries(
  Object.keys(rules).map((name) => [
    name,
    (['vendor', 'storefront'].includes(name)
      ? 'clients'
      : ['worker', 'api'].includes(name)
        ? 'backends'
        : 'packages') +
      '/' +
      name,
  ])
);
const manifest = (name) => JSON.parse(read(workspaces[name] + '/package.json'));
function edge(name, file, spec) {
  const base = workspaces[name];
  if (spec.startsWith('.') || spec.startsWith('@/')) {
    const dest = path.posix.join(
      spec.startsWith('@/') ? base + '/src' : path.posix.dirname(file),
      spec.replace(/^@\//, '')
    );
    assert.ok(dest.startsWith(base + '/src/'), file + ' reaches outside src via ' + spec);
    return dest;
  }
  if (spec.startsWith('@ecomsaas/')) {
    const [, target, ...sub] = spec.split('/');
    assert.ok(rules[name].includes(target), file + ' depends on ' + spec);
    assert.ok(
      Object.hasOwn(manifest(name).dependencies ?? {}, '@ecomsaas/' + target),
      file + ' lacks dependency ' + target
    );
    assert.ok(
      Object.hasOwn(manifest(target).exports, ['.', ...sub].join('/')),
      file + ' uses a private entry point ' + spec
    );
  } else
    assert.ok(!['domain', 'contracts', 'application'].includes(name), file + ' imports ' + spec);
}
function dependencies(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const refs = [];
  function visit(n) {
    let spec;
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) spec = n.moduleSpecifier;
    else if (ts.isImportTypeNode(n)) spec = n.argument.literal;
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference))
      spec = n.moduleReference.expression;
    else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        n.expression.getText(tree) === 'require')
    )
      spec = n.arguments[0];
    if (spec) {
      if (ts.isStringLiteralLike(spec)) refs.push(spec.text);
      else
        assert.ok(
          file.endsWith('/infrastructure/src/secrets/SecretsManager.ts') &&
            spec.getText(tree) === 'moduleName' &&
            source.includes("const moduleName = '@infisical/sdk'"),
          file + ' has an unreviewed computed import'
        );
    }
    ts.forEachChild(n, visit);
  }
  visit(tree);
  return refs;
}
test('workspace dependencies use exported, inward-facing entry points with no local cycles', () => {
  for (const [name, dir] of Object.entries(workspaces)) {
    const files = new Set(
      readdirSync(new URL(dir + '/src/', root), { recursive: true })
        .filter((x) => /\.tsx?$/.test(x) && !/\.(test|spec|stories|d)\.tsx?$/.test(x))
        .map((x) => dir + '/src/' + x)
    );
    const visiting = new Set(),
      done = new Set();
    function walk(f) {
      if (done.has(f)) return;
      assert.ok(!visiting.has(f), 'Import cycle ' + [...visiting, f].join(' -> '));
      visiting.add(f);
      for (const spec of dependencies(f, read(f))) {
        const dest = edge(name, f, spec)?.replace(/\.js$/, '');
        if (!dest) continue;
        const resolved = [
          dest,
          dest + '.ts',
          dest + '.tsx',
          dest + '/index.ts',
          dest + '/index.tsx',
        ].find((x) => files.has(x));
        if (resolved) walk(resolved);
      }
      visiting.delete(f);
      done.add(f);
    }
    for (const f of files) walk(f);
  }
});
test('rejects cross-layer imports, re-exports, dynamic and relative escapes', () => {
  const file = 'packages/application/src/example.ts';
  for (const source of [
    "export * from '@ecomsaas/api-client'",
    "import type {X} from 'react'",
    "import('../../ui/src/index')",
    "require('@ecomsaas/infrastructure')",
  ]) {
    const refs = dependencies(file, source);
    assert.equal(refs.length, 1);
    assert.throws(() => edge('application', file, refs[0]));
  }
});
