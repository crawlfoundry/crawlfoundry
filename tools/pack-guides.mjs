// Packs the guides for agents. Their source is packages/knowledge/plugin/skills, a folder that Claude
// Code, Codex and others load as a plugin. The server hands the same texts out with a connection.
//   node tools/pack-guides.mjs   after every change, tests/fast/guides.test.mjs compares
import { createHash } from 'node:crypto'
import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const folder = resolve(import.meta.dirname, '../packages/knowledge')
const lf = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

// Every file this script writes with the content it should have.
export function packed() {
  const files = globSync('plugin/skills/*/SKILL.md', { cwd: folder }).sort()
  const guides = files.map((file) => [basename(dirname(file)), lf(join(folder, file))])
  const json = (value) => JSON.stringify(value, null, 2) + '\n'
  // Programs fetch a plugin again when its version changes, so the version follows the texts.
  const hash = createHash('sha256').update(json(guides)).digest('hex').slice(0, 8)
  const { $schema, ...manifest } = JSON.parse(lf(join(folder, 'plugin/plugin.json')))
  manifest.version = `${manifest.version.split('+')[0]}+${hash}`
  const { version, license, repository } = manifest
  return new Map([
    [
      join(folder, 'src/guides.json'),
      json({ version, license, repository, files: Object.fromEntries(guides) }),
    ],
    [join(folder, 'plugin/plugin.json'), json({ $schema, ...manifest })],
    [join(folder, 'plugin/.claude-plugin/plugin.json'), json(manifest)],
  ])
}

if (import.meta.main) for (const [path, text] of packed()) writeFileSync(path, text)
