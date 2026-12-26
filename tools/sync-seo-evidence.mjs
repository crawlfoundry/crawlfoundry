#!/usr/bin/env node
// Copies the SEO knowledge base of seo-evidence-skills into packages/knowledge and guards the copy.
//
//   node tools/sync-seo-evidence.mjs --source <folder> [--pin <commit>] [--target <dir>]
//   node tools/sync-seo-evidence.mjs --check [--target <dir>]
//
// The source is a clone of https://github.com/lia-xim/seo-evidence-skills. In a clone the files are
// read from the pinned commit (default HEAD), so local edits never leak into the copy. A folder
// without git history needs --pin with the full commit it was taken from.
// --check fails when a copied file, the notice or the bundled corpus differs from lock.json.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    pin: { type: 'string' },
    target: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
})
const target = resolve(values.target ?? join(root, 'packages', 'knowledge'))
const LICENSE = 'LICENSE-CONTENT'
const CORPUS = 'src/corpus.json'

const lf = (text) => text.replaceAll('\r\n', '\n')
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

/** Upstream files the copy keeps: knowledge and skills, without the generated duplicate of the knowledge. */
function included(path) {
  if (/^knowledge\/[A-Za-z0-9-]+\.md$/.test(path)) return true
  return /^skills\/[a-z0-9-]+\/.+$/.test(path) && !path.startsWith('skills/seo-knowledge/references/')
}

function walk(dir, base = dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return walk(path, base)
    return [relative(base, path).replaceAll('\\', '/')]
  })
}

function readSource(source, pin) {
  const git = (...args) =>
    execFileSync('git', ['-C', source, ...args], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    })
  if (existsSync(join(source, '.git'))) {
    const commit = git('rev-parse', '--verify', (pin ?? 'HEAD') + '^{commit}').trim()
    const paths = git('ls-tree', '-r', '--name-only', '-z', commit).split('\0').filter(Boolean)
    return { commit, paths, read: (path) => lf(git('show', commit + ':' + path)) }
  }
  if (!pin || !/^[0-9a-f]{40}$/.test(pin))
    fail('A source folder without git history needs --pin with the full 40-digit commit.')
  return {
    commit: pin,
    paths: walk(source),
    read: (path) => lf(readFileSync(join(source, path), 'utf8')),
  }
}

function notice(meta) {
  return [
    'Crawl Foundry SEO knowledge base (@crawlfoundry/knowledge)',
    '',
    'The files in content/ are an unmodified copy of SEO Evidence Skills',
    `${meta.repository}`,
    `version ${meta.upstreamVersion}, commit ${meta.commit},`,
    'by Crawl Foundry, licensed under Creative Commons Attribution 4.0 International',
    '(CC BY 4.0). The license text is in LICENSE-CONTENT and at',
    'https://creativecommons.org/licenses/by/4.0/.',
    '',
    'Copied: knowledge/ and skills/. Not copied: sources/ (video notes), plugins/ (role',
    'playbooks), scripts/ and skills/seo-knowledge/references/, a generated duplicate of',
    'knowledge/. src/corpus.json bundles the same texts unchanged for offline use.',
    '',
    `Knowledge version: ${meta.version}`,
    '',
    'The code in src/, the guides in plugin/ and tools/sync-seo-evidence.mjs belong to',
    'Crawl Foundry and are licensed under AGPL-3.0-only, see LICENSE in the repository root.',
    '',
  ].join('\n')
}

/** Files derived from the metadata and the copied texts. */
function derived(meta, files) {
  const checksums = Object.fromEntries(
    Object.keys(files)
      .sort(byPath)
      .map((path) => [path, sha256(files[path])]),
  )
  const content = Object.fromEntries(
    Object.keys(files)
      .filter((path) => path.startsWith('content/'))
      .sort(byPath)
      .map((path) => [path.slice('content/'.length), files[path]]),
  )
  const json = (value) => JSON.stringify(value, null, 2) + '\n'
  return {
    'lock.json': json({ ...meta, files: checksums }),
    NOTICE: notice(meta),
    [CORPUS]: json({ ...meta, files: content }),
  }
}

function localFiles() {
  const files = {}
  for (const path of walk(join(target, 'content'))) {
    files['content/' + path] = lf(readFileSync(join(target, 'content', path), 'utf8'))
  }
  if (existsSync(join(target, LICENSE))) files[LICENSE] = lf(readFileSync(join(target, LICENSE), 'utf8'))
  return files
}

function check() {
  const lockPath = join(target, 'lock.json')
  if (!existsSync(lockPath)) fail('Missing ' + lockPath + '. Run the sync first.')
  const { files: expected, ...meta } = JSON.parse(readFileSync(lockPath, 'utf8'))
  const actual = localFiles()
  const problems = []
  for (const [path, sum] of Object.entries(expected)) {
    if (!(path in actual)) problems.push('missing ' + path)
    else if (sha256(actual[path]) !== sum) problems.push('changed by hand ' + path)
  }
  for (const path of Object.keys(actual))
    if (!(path in expected)) problems.push('not in lock.json ' + path)
  for (const [path, text] of Object.entries(derived(meta, actual))) {
    if (path === 'lock.json') continue
    const file = join(target, path)
    if (!existsSync(file) || lf(readFileSync(file, 'utf8')) !== text)
      problems.push('out of date ' + path)
  }
  if (meta.version !== `${meta.upstreamVersion}+${String(meta.commit).slice(0, 7)}`)
    problems.push('version does not match the pinned commit')
  if (problems.length) {
    fail(
      'The SEO knowledge copy differs from lock.json:\n' +
        problems.map((p) => '  ' + p).join('\n') +
        '\nUpdate it only with: pnpm seo-evidence:sync --source <clone> --pin <commit>',
    )
  }
  console.log(`SEO knowledge ${meta.version}: ${Object.keys(expected).length} files match lock.json.`)
}

function sync() {
  if (!values.source) fail('Pass --source <folder> or --check.')
  const source = resolve(values.source)
  const { commit, paths, read } = readSource(source, values.pin)
  const plugin = JSON.parse(read('.claude-plugin/plugin.json'))
  if (!/^\d+\.\d+\.\d+$/.test(plugin.version ?? '')) fail('The source has no plugin version.')
  const license = read('LICENSE')
  if (!license.startsWith('Attribution 4.0 International')) fail('The source LICENSE is not CC BY 4.0.')
  const files = { [LICENSE]: license }
  for (const path of paths.filter(included).sort(byPath)) files['content/' + path] = read(path)
  const topics = paths.filter((path) => /^knowledge\/[a-z0-9-]+\.md$/.test(path))
  if (topics.length === 0) fail('The source has no knowledge/ topics.')
  const meta = {
    repository: plugin.repository ?? 'https://github.com/lia-xim/seo-evidence-skills',
    commit,
    upstreamVersion: plugin.version,
    version: `${plugin.version}+${commit.slice(0, 7)}`,
    license: 'CC-BY-4.0',
  }
  rmSync(join(target, 'content'), { recursive: true, force: true })
  const outputs = { ...files, ...derived(meta, files) }
  for (const [path, text] of Object.entries(outputs)) {
    const file = join(target, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  console.log(`Synced SEO knowledge ${meta.version}: ${Object.keys(files).length} files.`)
}

if (values.check) check()
else sync()
