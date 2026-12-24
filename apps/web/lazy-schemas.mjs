import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'

const contracts = /[\\/]packages[\\/]contracts[\\/]src[\\/][\w-]+\.ts$/
const helper = fileURLToPath(new URL('./src/lazy-schema.ts', import.meta.url))
// What a schema offers to derive another one. `Object.fromEntries` or `X.options.filter`
// are no schemas and keep running at once.
const derive =
  /^(?:extend|safeExtend|pick|omit|required|refine|transform|pipe|or|exclude|keyof|nullable|optional|max)$/

// Whether a constant is `z.string().max(9)` or `Other.extend({})`.
function schema(node) {
  if (node?.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return false
  let root = node
  while (root.type === 'CallExpression' || root.type === 'MemberExpression')
    root = root.callee ?? root.object
  return (
    root.name === 'z' || (node.callee.object.name !== 'Object' && derive.test(node.callee.property.name))
  )
}

// `const A = z.object({})` becomes `const A = lazySchema(() => z.object({}))`. The value and
// its type stay the same, and the bundler can drop a schema that nothing reads.
export function lazyContracts(code, file) {
  const edits = []
  for (const statement of parseSync(file, code).program.body) {
    const declaration = statement.declaration ?? statement
    if (declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
    for (const { id, init } of declaration.declarations)
      if (id.type === 'Identifier' && schema(init)) edits.push(init)
  }
  if (!edits.length) return undefined
  let result = ''
  let from = 0
  for (const { start, end } of edits) {
    result +=
      code.slice(from, start) + '/* @__PURE__ */ lazySchema(() => ' + code.slice(start, end) + ')'
    from = end
  }
  return `import { lazySchema } from ${JSON.stringify(helper)}\n` + result + code.slice(from)
}

export function lazySchemas() {
  return {
    name: 'lazy-schemas',
    apply: 'build',
    enforce: 'pre',
    transform: {
      filter: { id: contracts },
      handler: (code, id) => lazyContracts(code, id),
    },
  }
}
