import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { basename, posix } from 'node:path'

const skipped = new Set(['node_modules', 'dist', '.agent-work', '.build', '.local', '.git', 'knowledge'])
const find = (pattern: string) =>
  globSync(pattern, { exclude: (path) => skipped.has(basename(path)) })
    .map((path) => path.replaceAll('\\', '/'))
    .sort()
const read = (path: string) => readFileSync(path, 'utf8')
const pages = find('**/*.md')
const text = new Map(pages.map((path) => [path, read(path)]))

function anchors(path: string) {
  const source = text.get(path) ?? read(path)
  const slug = (heading: string) =>
    heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
  return new Set([
    ...[...source.matchAll(/^#+\s+(.*)$/gm)].map((match) => slug(match[1]!)),
    ...[...source.matchAll(/<a id="([^"]+)"/g)].map((match) => match[1]!),
  ])
}
// Every match that fails, named with its file and line.
function broken(pattern: RegExp, fails: (value: string, path: string) => boolean) {
  return [...text].flatMap(([path, source]) =>
    [...source.matchAll(pattern)]
      .filter((match) => fails(match[1]!, path))
      .map((match) => `${path}:${source.slice(0, match.index).split('\n').length} ${match[1]}`),
  )
}

await test('documentation links reach an existing file and heading', () => {
  assert.ok(pages.includes('docs/public/installation.md') && pages.includes('README.md'))
  assert.deepEqual(
    broken(/\]\(([^)\s]+)\)/g, (href, path) => {
      if (/^[a-z]+:/.test(href)) return false
      const [file = '', anchor] = href.split('#')
      const target = file ? posix.join(posix.dirname(path), decodeURIComponent(file)) : path
      if (!existsSync(target)) return true
      return !!anchor && statSync(target).isFile() && !anchors(target).has(decodeURIComponent(anchor))
    }),
    [],
  )
})

await test('public pages exist in both languages and never point into the source tree', () => {
  const names = (folder: string) => find(`${folder}/*.md`).map((path) => basename(path))
  assert.deepEqual(names('docs/public'), names('docs/public/de'))
  assert.deepEqual(
    broken(/\]\(([^)\s#]+)[^)]*\)/g, (href, path) => {
      if (!path.startsWith('docs/public/') || href.startsWith('https://')) return false
      return posix.dirname(posix.join(posix.dirname(path), href)) !== posix.dirname(path)
    }),
    [],
  )
})

await test('documented commands, paths and variables exist', () => {
  const scripts = new Set(
    find('{package.json,{apps,packages}/*/package.json}').flatMap((path) =>
      Object.keys((JSON.parse(read(path)) as { scripts?: object }).scripts ?? {}),
    ),
  )
  const usage = read('deploy/cf-options.ts').matchAll(/' {2}node cf\.mjs ([a-z|-]+)/g)
  const commands = new Set([...usage].flatMap((match) => match[1]!.split('|')))
  const code = find('{apps,packages,deploy,tools,tests,.github}/**/*.{ts,tsx,mjs,sql,yaml,yml,ps1}')
    .map(read)
    .join('\n')
  assert.ok(commands.size > 10 && scripts.has('check'))
  assert.deepEqual(
    [
      ...broken(
        /(?:`|^|corepack )pnpm (?:run )?([a-z]+(?::[a-z:]+)?)(?=[`\s])/gm,
        (name) => !scripts.has(name) && !['install', 'exec', 'add'].includes(name),
      ),
      ...broken(/cf\.mjs ([a-z-]+)/g, (name) => !commands.has(name)),
      ...broken(/`((?:apps|packages|tools|tests|deploy|docs)\/[\w./-]+)`/g, (path) => {
        return !existsSync(path) && !/^(apps|packages)\/[a-z-]+\/dist/.test(path)
      }),
      ...broken(/\b(CF_[A-Z_]+[A-Z])\b/g, (name) => !code.includes(name)),
    ],
    [],
  )
})
