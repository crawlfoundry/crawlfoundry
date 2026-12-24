// The command line programs use only a few of the shared contracts. Without this step a
// bundle keeps and evaluates all of them, which takes most of the time a command runs.
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Every constant of the contracts only describes data. Marked as pure, unused ones are left out.
function pure(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest)
  let result = ''
  let end = 0
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const))
      continue
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!initializer || !ts.isIdentifier(name) || ts.isFunctionLike(initializer)) continue
      const start = ts.skipTrivia(text, initializer.pos)
      result += `${text.slice(end, start)}/* @__PURE__ */ (() => (${text.slice(start, initializer.end)}))()`
      end = initializer.end
    }
  }
  return result + text.slice(end)
}

const finished = new Map()
export function leanSource(path, text) {
  const known = finished.get(text)
  if (known) return known
  // The same functions, but only from a direct namespace the bundler drops the unused ones.
  const source = text.replace(/^import \{ z \} from 'zod'/m, "import * as z from 'zod'")
  const result = /[/\\]packages[/\\]contracts[/\\]src[/\\]/.test(path) ? pure(path, source) : source
  finished.set(text, result)
  return result
}

export const lean = {
  name: 'lean',
  setup(builder) {
    builder.onLoad({ filter: /[/\\](apps|deploy|packages|tests)[/\\][^.]*\.ts$/ }, ({ path }) => ({
      contents: leanSource(path, readFileSync(path, 'utf8')),
      loader: 'ts',
    }))
  },
}
