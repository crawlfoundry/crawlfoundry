// A link from the app opens the right heading of the documentation, in both languages.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { docsPages } from '../../apps/web/src/docs-links.ts'

const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replaceAll(' ', '-')
await test('every documentation link of the app points to an existing heading', async () => {
  for (const page of Object.values(docsPages))
    for (const link of Object.values(page)) {
      const [file, part] = link.split('#')
      const text = await readFile(new URL('../../docs/public/' + file, import.meta.url), 'utf8')
      const anchors = [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading = '']) => anchor(heading))
      assert.ok(part && anchors.includes(part), link)
    }
})
await test('a folder reaches the server as one word', async () => {
  const { commandLine } = await import('../../apps/web/src/command-line.ts')
  const name = 'backup-auto'
  assert.equal(
    commandLine({ name, folder: '/mnt/usb/daily' }),
    'node dist/cf.mjs backup-auto --directory /mnt/usb/daily',
  )
  assert.equal(
    commandLine({ name, folder: "/mnt/a b'; rm -rf x" }),
    "node dist/cf.mjs backup-auto --directory '/mnt/a b'\\''; rm -rf x'",
  )
  assert.equal(
    commandLine({ name, folder: '/mnt/a b' }, '1.2.3'),
    "docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v '/mnt/a b:/copies' " +
      'ghcr.io/crawlfoundry/crawlfoundry:1.2.3 backup-auto --directory /copies',
  )
})
