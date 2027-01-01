import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '../../../..')

// Fixed ustar fields for three short names. Owner, group and time are always zero.
function entry({ name, mode, data }) {
  const header = Buffer.alloc(512)
  const octal = (value, width) => value.toString(8).padStart(width, '0')
  header.write('package/' + name)
  header.write(octal(mode, 7), 100)
  header.write('0000000', 108)
  header.write('0000000', 116)
  header.write(octal(data.length, 11), 124)
  header.write('00000000000', 136)
  header.fill(32, 148, 156)
  header.write('0', 156)
  header.write('ustar', 257)
  header.write('00', 263)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  header.write(octal(checksum, 6) + '\0 ', 148)
  return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
}

export async function buildStarter(output) {
  const built = await build({
    absWorkingDir: root,
    entryPoints: ['apps/external-agent/src/starter/main.ts'],
    banner: { js: '#!/usr/bin/env node' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    legalComments: 'eof',
    metafile: true,
    write: false,
  })
  if (
    Object.values(built.metafile.outputs).some((out) =>
      out.imports.some((entry) => !entry.path.startsWith('node:')),
    )
  )
    throw new Error('Unexpected starter dependency')
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const pkg = {
    name: 'crawlfoundry-starter',
    version,
    private: true,
    type: 'module',
    license: 'AGPL-3.0-only',
    bin: { 'cf-starter': './starter.mjs' },
    files: ['starter.mjs', 'LICENSE'],
    engines: { node: '>=24.15' },
  }
  const files = [
    { name: 'package.json', mode: 0o644, data: Buffer.from(JSON.stringify(pkg, null, 2)) },
    { name: 'starter.mjs', mode: 0o755, data: built.outputFiles[0].contents },
    { name: 'LICENSE', mode: 0o644, data: await readFile(join(root, 'LICENSE')) },
  ]
  const fileName = `starter-${pkg.version}.tgz`
  const source = gzipSync(Buffer.concat([...files.flatMap(entry), Buffer.alloc(1024)]))
  if (output) {
    await mkdir(output, { recursive: true })
    for (const { name, mode, data } of files) await writeFile(join(output, name), data, { mode })
    await writeFile(join(output, fileName), source)
  }
  return { fileName, source }
}

if (import.meta.main) await buildStarter(join(root, 'apps/external-agent/starter/dist'))
