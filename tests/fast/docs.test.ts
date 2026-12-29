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

await test('both installation guides verify the same immutable installer the README runs', () => {
  const command = (path: string) => {
    const body = read(path)
    const match =
      /^docker run --rm -v \/var\/run\/docker\.sock:\/var\/run\/docker\.sock (ghcr\.io\/crawlfoundry\/crawlfoundry@sha256:[a-f0-9]{64}) install$/m.exec(
        body,
      )
    assert.ok(match, path)
    return match
  }
  const [install, image] = command('README.md')
  for (const path of ['docs/public/installation.md', 'docs/public/de/installation.md']) {
    const text = read(path)
    const verify =
      'cosign verify ' +
      image +
      ' --certificate-identity https://github.com/crawlfoundry/crawlfoundry/.github/workflows/images.yml@refs/heads/main' +
      ' --certificate-oidc-issuer https://token.actions.githubusercontent.com'
    assert.equal(command(path)[0], install)
    assert.ok(text.slice(0, text.indexOf(install)).split('\n').includes(verify), path)
  }
})

await test('Docker recovery and reset examples keep input, paths and volume selection explicit', () => {
  for (const prefix of ['docs/public/', 'docs/public/de/']) {
    const account = read(prefix + 'account.md')
    const guide = read(prefix + 'installation.md')
    const recovery = read(prefix + 'recovery.md')
    const line = (source: string, action: string) => {
      const rows = source
        .split(/\r?\n/)
        .filter((s) => s.startsWith('docker run ') && s.includes(' "$IMAGE" ' + action + ' '))
      assert.equal(rows.length, 1, prefix + action)
      return rows[0]!
    }
    assert.match(
      account,
      /reset --home "\$HOME\/crawl\/instance" --email "\$EMAIL" < "\$NEW_PASSWORD_FILE"/,
    )
    assert.match(
      line(account, 'reset'),
      / -i .* reset --name crawlfoundry --email "\$EMAIL" < "\$NEW_PASSWORD_FILE"$/,
    )
    assert.match(line(guide, 'maps'), / -i .* maps < map-profile\.json$/)
    const restore = line(recovery, 'restore')
    assert.ok(restore.includes('src=$ARCHIVE,dst=/backup.cfb,readonly'))
    assert.ok(restore.includes('src=$RECOVERY_KEY,dst=/recovery.key,readonly'))
    assert.ok(restore.includes('restore --name recovered --archive /backup.cfb --key /recovery.key'))
    assert.ok(line(recovery, 'candidates').includes('candidates --name recovered'))
    assert.match(
      line(recovery, 'resume'),
      / -i .* resume --name recovered --from crawlfoundry .* --reconciled < "\$NEW_PASSWORD_FILE"$/,
    )
  }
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
