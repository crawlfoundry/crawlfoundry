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
const packages = []
for (const path of ['apps', 'packages']) {
  for (const entry of readdirSync(resolve(root, path), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const folder = path + '/' + entry.name
    packages.push(folder)
    const info = JSON.parse(readFileSync(resolve(root, folder, 'package.json'), 'utf8'))
    for (const [sub, target] of Object.entries(info.exports)) {
      paths.set(info.name + (sub === '.' ? '' : sub.slice(1)), resolve(root, folder, target))
    }
  }
}
const allowed = {
  'packages/contracts': [],
  'packages/ui': [],
  'packages/knowledge': [],
  'packages/database': ['packages/contracts'],
  'packages/core': ['packages/contracts', 'packages/database', 'packages/knowledge'],
  'apps/worker': ['packages/core', 'packages/database', 'packages/contracts', 'packages/knowledge'],
  'apps/server': ['packages/core', 'packages/contracts', 'packages/database', 'packages/knowledge'],
  'apps/web': ['packages/ui', 'packages/contracts'],
  'apps/lab': ['packages/contracts'],
  'apps/external-agent': ['packages/contracts'],
  'apps/renderer': ['packages/contracts'],
}

export function inspectFile(file, content = readFileSync(file, 'utf8'), cache) {
  const label = name(file)
  const dependencies = []
  const source = ts.createSourceFile(file, content, {
    languageVersion: ts.ScriptTarget.Latest,
    jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
  })
  const owner = pkg(label)
  const browser = ['apps/web', 'packages/ui', 'packages/contracts'].includes(owner)
  function check(specifier, onlyType, dynamic = false) {
    if (!specifier || !ts.isStringLiteralLike(specifier))
      throw new Error('Unresolved import in ' + label)
    const spec = specifier.text
    if (owner === 'apps/web' && spec.startsWith('.') && /\.(css|svg)$/.test(spec)) {
      const asset = resolve(dirname(file), spec)
      if (!name(asset).startsWith('apps/web/src/') || !ts.sys.fileExists(asset))
        throw new Error('Invalid stylesheet or image ' + spec + ' in ' + label)
      return
    }
    const target =
      paths.get(spec) ??
      ts.resolveModuleName(spec, file, options, ts.sys, cache).resolvedModule?.resolvedFileName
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
    if (remote === owner && !onlyType && !dynamic) dependencies.push(path)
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
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      check(node.moduleReference.expression, node.isTypeOnly)
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      check(node.argument.literal, true)
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node
      const bindings = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause
      const types =
        clause?.isTypeOnly ||
        (!clause?.name &&
          bindings?.elements?.length &&
          bindings.elements.every((item) => item.isTypeOnly))
      if (node.moduleSpecifier) check(node.moduleSpecifier, Boolean(types))
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      check(node.arguments[0], false, node.expression.kind === ts.SyntaxKind.ImportKeyword)
    ts.forEachChild(node, visit)
  }
  // Most files only import at the top. Look deeper if the remaining text could refer to a module.
  const declared = source.statements.filter(
    (node) => ts.isImportDeclaration(node) || ts.isExportDeclaration(node),
  )
  let rest = ''
  let end = 0
  for (const node of declared) {
    rest += content.slice(end, node.pos)
    end = node.end
  }
  if (/import|require|module|namespace|\\u/.test(rest + content.slice(end))) visit(source)
  else declared.forEach(visit)
  return dependencies
}

export function verifyImports() {
  const cache = ts.createModuleResolutionCache(
    root,
    ts.sys.useCaseSensitiveFileNames ? (path) => path : (path) => path.toLowerCase(),
    options,
  )
  for (const dir of packages) {
    if (!Object.hasOwn(allowed, dir)) throw new Error('Missing import policy for ' + dir)
    const src = resolve(root, dir, 'src')
    const graph = new Map()
    for (const file of readdirSync(src, { recursive: true })) {
      if (!/\.(?:[mc]?[jt]s|[jt]sx)$/.test(file)) continue
      const path = resolve(src, file)
      graph.set(name(path), inspectFile(path, undefined, cache))
    }
    // A type reference or lazy load does not participate in static initialization.
    const stack = []
    function visit(path) {
      const edges = graph.get(path)
      if (!edges) return
      const index = stack.indexOf(path)
      if (index >= 0) throw new Error('Circular import: ' + [...stack.slice(index), path].join(' -> '))
      stack.push(path)
      for (const edge of edges) visit(edge)
      stack.pop()
      graph.delete(path)
    }
    for (const path of graph.keys()) visit(path)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) verifyImports()
