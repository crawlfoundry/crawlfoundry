import { readFileSync } from 'node:fs'
const approved = new Set([
  'MIT',
  'Apache-2.0',
  'OFL-1.1',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Unlicense',
  'ISC',
  '(MIT OR CC0-1.0)',
])
const entries = Object.entries(JSON.parse(readFileSync(0, 'utf8')))
let checked = 0
for (const [id, packages] of entries) {
  if (!approved.has(id)) {
    console.error(
      'Review new production license',
      id,
      packages.map((item) => item.name),
    )
    process.exitCode = 1
  }
  checked += packages.length
}
if (!checked) throw new Error('No dependency metadata')
console.log(checked + ' runtime dependency names across ' + entries.length + ' license declarations')
