import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// A relative import resolves next to the file, a package import through its exports.
const locate = (file, specifier) =>
  specifier.startsWith('.')
    ? resolve(dirname(file), specifier)
    : fileURLToPath(import.meta.resolve(specifier))

// Follows the spreads of a dictionary statically and returns every key with its source file.
function entries(file, name) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  const imports = new Map()
  let object
  for (const node of source.statements) {
    const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined
    if (bindings && ts.isNamedImports(bindings))
      for (const spec of bindings.elements)
        imports.set(spec.name.text, [node.moduleSpecifier.text, (spec.propertyName ?? spec.name).text])
    if (ts.isVariableStatement(node))
      for (const declaration of node.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
          object = declaration.initializer
  }
  while (
    object &&
    (ts.isAsExpression(object) ||
      ts.isSatisfiesExpression(object) ||
      ts.isParenthesizedExpression(object))
  )
    object = object.expression
  const where = relative(root, file).replaceAll('\\', '/')
  assert.ok(object && ts.isObjectLiteralExpression(object), `${name} in ${where} is no object literal`)
  return object.properties.flatMap((property) => {
    if (ts.isSpreadAssignment(property)) {
      const target = ts.isIdentifier(property.expression) && imports.get(property.expression.text)
      assert.ok(target, `${where} spreads a dictionary that is not a named import`)
      return entries(locate(file, target[0]), target[1])
    }
    const key = property.name
    assert.ok(
      key && (ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key)),
      `${where} has a computed message key`,
    )
    return [[key.text, where]]
  })
}

test('message dictionaries never override each other in the merged catalog', () => {
  const owners = new Map()
  for (const [key, where] of entries(resolve(root, 'apps/web/src/messages.ts'), 'messages'))
    owners.set(key, [...(owners.get(key) ?? []), where])
  const collisions = [...owners].filter(([, files]) => files.length > 1)
  assert.ok(owners.size > 100, 'the catalog was not resolved')
  assert.deepEqual(collisions, [])
})
