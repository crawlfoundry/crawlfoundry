import { createRequire } from 'node:module'

const web = createRequire(new URL('../apps/web/package.json', import.meta.url))
const required = new Map()
function placeholders(parts, names) {
  for (const { type, value, options, children } of parts) {
    // ICU literals and the plural pound sign take no argument.
    if (type !== 0 && type !== 7) names.add(value)
    for (const branch of Object.values(options ?? {})) placeholders(branch.value, names)
    if (children) placeholders(children, names)
  }
}

function argumentsFor(key) {
  if (!required.has(key)) {
    const { messages } = web('./src/messages.ts')
    const { paymentLabel } = web('./src/balance-wording.ts')
    const { IntlMessageFormat } = web('intl-messageformat')
    const names = new Set()
    for (const label of [key, paymentLabel(key, true), paymentLabel(key, 'cloud')]) {
      const text = messages[label]?.[0]
      if (text?.includes('{')) placeholders(new IntlMessageFormat(text, 'de').getAst(), names)
    }
    required.set(key, names)
  }
  return required.get(key)
}

// Resolve Translate itself, including aliases, page.t and calls through a hook.
export function missingValues(checker, call) {
  const declaration = checker.getResolvedSignature(call)?.declaration
  if (
    declaration?.parent.name?.text !== 'Translate' ||
    !declaration.getSourceFile().fileName.endsWith('/messages.ts')
  )
    return []
  const [key, values] = call.arguments
  const label = checker.getTypeAtLocation(key)
  // A Label selected at runtime (even after excluding a key) has no known set of arguments.
  if (label.isUnion()) {
    const all = checker.getTypeAtLocation(declaration.parameters[0])
    const source = checker.getSymbolAtLocation(key)?.valueDeclaration
    if (checker.isTypeAssignableTo(all, label)) return []
    if (source && checker.isTypeAssignableTo(all, checker.getTypeAtLocation(source))) return []
  }
  const args = values && checker.getTypeAtLocation(values)
  return (label.isUnion() ? label.types : [label]).flatMap((type) => {
    if (!type.isStringLiteral()) return []
    const fields = [...argumentsFor(type.value)]
    return fields
      .filter((name) => !args?.getProperty(name) && !args?.getNonNullableType().getStringIndexType())
      .map((name) => type.value + '.' + name)
  })
}

export const translationRule = {
  meta: { schema: [], messages: { missing: 'Missing translation values for {{fields}}.' } },
  create(context) {
    const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices
    const checker = program.getTypeChecker()
    return {
      CallExpression(node) {
        if (!node.arguments.length || node.arguments.length > 3) return
        const missing = missingValues(checker, esTreeNodeToTSNodeMap.get(node))
        if (missing.length)
          context.report({ node, messageId: 'missing', data: { fields: missing.join(', ') } })
      },
    }
  },
}
