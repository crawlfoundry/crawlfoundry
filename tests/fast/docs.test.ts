import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync, statSync } from 'node:fs'
import { basename, posix } from 'node:path'
import { chatLimits } from '@crawlfoundry/contracts/chat'
import { SearchPage, searchPageSize } from '@crawlfoundry/contracts/search'
import { renderPreview } from '../../tools/quickstart/prepare.ts'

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

await test('both chat guides link from setup and explain availability, caps and retention', () => {
  const perChat = chatLimits.conversationCents / 100
  const monthly = chatLimits.organizationMonthlyCents / 100
  const days = chatLimits.retentionDays
  for (const [prefix, unavailable, ...terms] of [
    [
      'docs/public/',
      /Cloud chat from your balance requires a separate agreement .*unavailable through Connect/,
      'off by default',
      'buys nothing and makes no changes',
      `€${perChat} per conversation`,
      `€${monthly} per month`,
      `${days} days after the last question`,
    ],
    [
      'docs/public/de/',
      /Cloud-Guthaben braucht der Betreiber .*Über Connect ist der Chat nicht verfügbar/,
      'ab Werk aus',
      'kauft nichts und ändert nichts',
      `${perChat} € je Gespräch`,
      `${monthly} € im Monat`,
      `${days} Tage nach der letzten Frage`,
    ],
  ] as const) {
    const path = prefix + 'chat.md'
    assert.ok(read('README.md').includes('(' + path + ')'), path)
    for (const page of ['getting-started', 'account', 'providers', 'mcp-displays'])
      assert.match(read(prefix + page + '.md'), /\]\(chat\.md[#)]/, prefix + page)
    const guide = read(path)
    assert.match(guide, unavailable)
    for (const term of ['OpenRouter', 'Ollama', ...terms])
      assert.ok(guide.includes(term), path + ' ' + term)
  }
})

await test('release notes keep layout claims within the covered pages and screen sizes', () => {
  const changes = read('CHANGELOG.md')
  assert.doesNotMatch(changes, /Every page .*same head|Alle Seiten .*dieselbe Kopfzeile/i)
  assert.doesNotMatch(changes, /No window scrolls|Kein Fenster rollt|every button stays in view/i)
})

await test('search guides stop at the last page accepted by the shared contract', () => {
  const last = 10_000
  const accepts = (page: number) => SearchPage.safeParse({ text: 'Rosen', page }).success
  assert.ok(accepts(last) && !accepts(last + 1))
  for (const [prefix, locale] of [
    ['docs/public/', 'en-US'],
    ['docs/public/de/', 'de-DE'],
  ] as const) {
    for (const [page, marker] of [
      ['chat', /Show all matches|Alle Treffer ansehen/],
      ['mcp-sites', /view: search_pages/],
      ['rest-api', /search\/pages\?/],
    ] as const) {
      const guide = read(prefix + page + '.md')
      const line = guide.split('\n').find((entry) => marker.test(entry))
      assert.ok(line, prefix + page)
      assert.ok(line.includes((last * searchPageSize).toLocaleString(locale)), prefix + page)
      if (page !== 'chat') assert.ok(line.includes(last.toLocaleString(locale)), prefix + page)
    }
  }
})

await test('setup and email guides point to the conditions for Connect delivery', () => {
  for (const [prefix, mail, reports] of [
    ['docs/public/', 'email-via-connect', 'customer-reports'],
    ['docs/public/de/', 'e-mail-über-connect', 'kundenberichte'],
  ] as const) {
    for (const page of ['account', 'users', 'getting-started', 'rest-api']) {
      const section = page === 'account' || page === 'users' ? mail : reports
      assert.ok(read(prefix + page + '.md').includes('(connect.md#' + section + ')'), prefix + page)
    }
    assert.match(read(prefix + 'installation.md'), /\[Connect\]\(connect\.md\).*Gemini/)
  }
})

await test('guides distinguish Cloud purchases in the app from access by programs', () => {
  for (const prefix of ['docs/public/', 'docs/public/de/']) {
    assert.match(read(prefix + 'spending.md'), /[Aa]gent.*\(chat\.md#/)
    for (const page of ['account', 'mcp-displays', 'rest-api', 'mcp', 'mcp-actions']) {
      const path = prefix + page + '.md'
      assert.doesNotMatch(
        read(path),
        /Cloud balance cannot pay for .*chat yet|from Cloud balance yet|(?:Chat|Agentenläufe) aus dem Cloud-Guthaben .*noch nicht freigeschaltet/,
        path,
      )
    }
  }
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
  const script = read('tools/quickstart/linux.sh')
  const version = /local version='(\d+\.\d+\.\d+)'/.exec(script)?.[1]
  assert.ok(version)
  assert.ok(script.includes("local image='" + image + "'"))
  assert.ok(read('tools/quickstart/Windows.cs').includes('const string Image = Preview.Image'))
  assert.ok(read('tools/quickstart/Setup.cs').includes('Preview.Version'))
  for (const path of ['README.md', 'docs/public/installation.md', 'docs/public/de/installation.md']) {
    const body = read(path)
    assert.equal(/\*\*(?:preview|Vorabversion) ([\d.]+)\*\*/i.exec(body)?.[1], version, path)
    const links = [...body.matchAll(/\/releases\/(?:download|tag)\/v([\d.]+)-preview\.1/g)]
    assert.equal(links.length, 4, path)
    for (const link of links) assert.equal(link[1], version, path)
  }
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

await test('one preview pins both downloads and rejects incomplete or older image sets', () => {
  const script = read('tools/quickstart/linux.sh')
  const image = 'ghcr.io/crawlfoundry/crawlfoundry@sha256:' + 'a'.repeat(64)
  const app = 'ghcr.io/crawlfoundry/app@sha256:' + 'b'.repeat(64)
  const { linux, windows } = renderPreview(script, '1.2.3', image, app)
  assert.ok(linux.includes("version='1.2.3' updates=yes"))
  assert.ok(linux.includes("local image='" + image + "'"))
  assert.ok(windows.includes('Version = "1.2.3"'))
  assert.ok(windows.includes('Image = "' + image + '"'))
  assert.ok(windows.includes('App = "' + app + '"'))
  assert.ok(windows.includes('Updates = true'))
  assert.throws(() => renderPreview(script, '0.0.5', image, app))
  assert.throws(() => renderPreview(script, '1.2.3', image, ''))
  assert.throws(() => renderPreview(script, '1.2.3', image.slice(0, -1), app))
  assert.throws(() => renderPreview(script, '1.2.3', image.replace('ghcr.io', 'example.org'), app))
})

const shellBlocks = (path: string) =>
  [...read(path).matchAll(/```sh\r?\n([\s\S]*?)\r?\n```/g)].map((match) => match[1]!.split(/\r?\n/))

await test('copied commands stop when cloning, entering or updating the repository fails', () => {
  for (const prefix of ['docs/public/', 'docs/public/de/']) {
    const path = prefix + 'installation.md'
    const blocks = shellBlocks(path).filter((lines) => lines[0]?.startsWith('git '))
    assert.deepEqual(
      blocks,
      [
        [
          'git clone https://github.com/crawlfoundry/crawlfoundry.git &&',
          '  cd crawlfoundry &&',
          '  node deploy/start.mjs',
        ],
        ['git pull --ff-only &&', '  node deploy/start.mjs --update'],
      ],
      path,
    )
  }
})

await test('a failed source build stops the copied install and renderer instructions', () => {
  for (const prefix of ['docs/public/', 'docs/public/de/']) {
    for (const file of ['installation.md', 'renderer.md']) {
      const blocks = shellBlocks(prefix + file).filter((block) =>
        block.some((line) => line.includes('node deploy/start.mjs --build')),
      )
      assert.equal(blocks.length, 1, prefix + file)
      const block = blocks[0]!
      assert.equal(block[0], 'node deploy/start.mjs --check &&')
      assert.equal(block[1]?.trim(), 'node deploy/start.mjs --build &&')
      assert.ok(block.slice(1, -1).every((command) => command.endsWith(' &&')))
      assert.equal(block.at(-1)?.trim(), 'node dist/cf.mjs status --home "$HOME/crawl/instance"')
    }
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
    const socket = 'docker run --rm -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" '
    assert.ok(guide.includes(socket + 'tracking --name crawlfoundry &&'))
    assert.ok(guide.includes(socket + 'status --name crawlfoundry'))
    const reuse = prefix.endsWith('de/') ? 'Zähler übernehmen' : 'Reuse counter'
    assert.ok(recovery.includes('**' + reuse + '**'))
    assert.ok(read('deploy/templates/tracking.md').includes('**' + reuse + '**'))
    const restore = line(recovery, 'restore')
    assert.ok(restore.includes('src=$ARCHIVE,dst=/backup.cfb,readonly'))
    assert.ok(restore.includes('src=$RECOVERY_KEY,dst=/recovery.key,readonly'))
    assert.ok(restore.includes('restore --name recovered --archive /backup.cfb --key /recovery.key'))
    assert.ok(line(recovery, 'candidates').includes('candidates --name recovered'))
    assert.match(
      line(recovery, 'resume'),
      / -i .* resume --name recovered --from crawlfoundry .* --reconciled < "\$NEW_PASSWORD_FILE"$/,
    )
    assert.ok(line(recovery, 'crawler').endsWith(' crawler --name recovered --enable'))
    assert.ok(line(recovery, 'status').endsWith(' status --name recovered'))
    assert.ok(
      line(recovery, 'autocomplete').endsWith(' autocomplete --name recovered --direct google-web'),
    )
    assert.match(line(recovery, 'providers'), / -i .* providers --name recovered < "\$PROVIDER_FILE"$/)
    assert.match(
      line(recovery, 'recover-organization'),
      / -i .* recover-organization --name recovered --email "\$OWNER_EMAIL" --organization "\$ORG_ID" --reconciled --new-password < "\$OWNER_PASSWORD_FILE"$/,
    )
  }
})

await test('the local REST and MCP examples keep keys out of commands and distinguish client IDs', () => {
  const origin = 'http://127.0.0.1:3100'
  for (const prefix of ['docs/public/', 'docs/public/de/']) {
    const api = read(prefix + 'rest-api.md')
    const mcp = read(prefix + 'mcp.md')
    for (const guide of [api, mcp]) {
      assert.ok(guide.includes('(getting-started.md#'))
      assert.ok(guide.includes('`customer.id`') && guide.includes('`data.customer.id`'))
    }
    assert.ok(api.includes(`api='${origin}/api/v1'`))
    assert.ok(api.includes('https://seo.example.org/api/v1'))
    assert.ok(api.includes('"$api/sites"'))
    const examples = [...api.matchAll(/```bash\r?\n([\s\S]*?)\r?\n\s*```/g)]
    assert.ok(examples.length >= 4)
    for (const [, command = ''] of examples) {
      assert.ok(command.includes('-H "@$HOME/.crawlfoundry-header"'))
      assert.doesNotMatch(command, /Authorization:|Bearer |cfk_|https?:\/\/</i)
    }
    assert.ok(mcp.includes(`codex mcp add crawlfoundry --url ${origin}/mcp`))
    assert.ok(mcp.includes(`--scope user crawlfoundry ${origin}/mcp`))
    assert.ok(mcp.includes('https://seo.example.org/mcp/<customerId>?tools=compact'))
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

await test('Connect documents tools, writing and loss limits without advertising unreleased agents', () => {
  const changes = read('CHANGELOG.md')
  for (const [path, tools, writing, cap] of [
    ['docs/public/connect.md', 'tools', 'company descriptions', '40% markup'],
    ['docs/public/de/connect.md', 'Werkzeuge', 'Firmentexte', '40 % Aufschlag'],
  ] as const) {
    const page = read(path)
    assert.ok(page.includes(cap))
    assert.doesNotMatch(page, /Action Center|\bagent(?:s|en\w*)?\b/i)
    assert.match(page, /20 .*UTC/)
    assert.match(page, /(?:three texts|drei Texte).*UTC/)
    const release = changes
      .split('\n')
      .find((line) => line.includes('Connect') && line.includes(writing))
    assert.ok(release)
    assert.doesNotMatch(release, /Action Center|\bagent(?:s|en\w*)?\b/i)
    for (const term of [tools, writing]) {
      assert.ok(page.includes(term), path + ' ' + term)
      assert.ok(changes.split('\n').some((line) => line.includes('Connect') && line.includes(term)))
    }
  }
})

await test('both guides explain conditional Connect access and keep app restrictions visible', () => {
  for (const [folder, local, apps, enabled, language] of [
    ['docs/public/', 'Local search volume', 'app answers', 'enabled', 'German'],
    ['docs/public/de/', 'Lokales Suchvolumen', 'App-Antworten', 'freigeschaltet', 'Deutsch'],
  ] as const) {
    const discovery = read(folder + 'keyword-discovery.md')
    const visibility = read(folder + 'visibility.md')
    for (const [guide, product] of [
      [discovery, local],
      [visibility, apps],
    ] as const) {
      const offer = guide.split('\n').find((line) => line.includes(product) && line.includes('Connect'))
      assert.ok(offer?.includes(enabled), folder + product)
    }
    assert.ok(visibility.split('\n').some((line) => line.includes('Gemini') && line.includes(language)))
  }
})
