import ts from 'typescript'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { assertBrowserModule } from './boundary.mjs'

const options = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowImportingTsExtensions: true,
  jsx: ts.JsxEmit.ReactJSX,
}
const root = resolve(import.meta.dirname, '..')
const name = (file) => relative(root, file).replaceAll('\\', '/')
const pkg = (file) => file.split('/').slice(0, 2).join('/')
const paths = new Map()
for (const path of ['apps', 'packages']) {
  for (const entry of readdirSync(resolve(root, path), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const folder = path + '/' + entry.name
    const info = JSON.parse(readFileSync(resolve(root, folder, 'package.json'), 'utf8'))
    for (const [sub, target] of Object.entries(info.exports)) {
      paths.set(info.name + (sub === '.' ? '' : sub.slice(1)), resolve(root, folder, target))
    }
  }
}
const allowed = {
  'packages/contracts': [],
  'packages/ui': [],
  'packages/database': ['packages/contracts'],
  'packages/core': ['packages/contracts', 'packages/database'],
  'apps/worker': ['packages/core', 'packages/database', 'packages/contracts'],
  'apps/server': ['packages/core', 'packages/contracts', 'packages/database'],
  'apps/web': ['packages/ui', 'packages/contracts'],
}

export function inspectFile(file) {
  const label = name(file)
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const owner = pkg(label)
  const browser = ['apps/web', 'packages/ui', 'packages/contracts'].includes(owner)
  function check(specifier, onlyType) {
    if (!specifier || !ts.isStringLiteralLike(specifier))
      throw new Error('Unresolved import in ' + label)
    const spec = specifier.text
    const target =
      paths.get(spec) ??
      ts.resolveModuleName(spec, file, options, ts.sys).resolvedModule?.resolvedFileName
    if (spec === '@crawlfoundry/ui/theme.css' && owner === 'apps/web') return
    if (!target && !spec.startsWith('node:'))
      throw new Error('Unresolved import ' + spec + ' in ' + label)
    const path = target ? name(target) : spec
    if (browser && (!onlyType || !spec.startsWith('@crawlfoundry/server/')))
      assertBrowserModule(target ?? spec)
    if (spec.startsWith('@crawlfoundry/') && !paths.has(spec))
      throw new Error('Private export in ' + label)
    if (path.includes('node_modules/') || spec.startsWith('node:')) return
    const remote = pkg(path)
    if (remote !== owner) {
      const routeTypes =
        owner === 'apps/web' &&
        remote === 'apps/server' &&
        onlyType &&
        path.startsWith('apps/server/src/routes/')
      if (
        !paths.has(spec) ||
        (!allowed[owner]?.includes(remote) && !routeTypes) ||
        path.includes('/test/') ||
        (remote === 'packages/database' && label.includes('/routes/'))
      )
        throw new Error('Invalid import ' + label + ' -> ' + path)
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) check(node.moduleSpecifier, Boolean(node.importClause?.isTypeOnly))
    if (ts.isExportDeclaration(node) && node.moduleSpecifier)
      check(node.moduleSpecifier, node.isTypeOnly)
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      check(node.arguments[0], false)
    ts.forEachChild(node, visit)
  }
  visit(source)
}

export function verifyImports() {
  for (const dir of Object.keys(allowed)) {
    const src = resolve(root, dir, 'src')
    for (const file of readdirSync(src, { recursive: true })) {
      if (/\.tsx?$/.test(file)) inspectFile(resolve(src, file))
    }
  }
}
