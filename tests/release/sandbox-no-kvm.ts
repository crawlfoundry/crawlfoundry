import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sandboxServices } from '../../deploy/sandbox/build.ts'

// Prepare outside the guest. The offline test needs no keys, user data or guest executable.
const destination = process.argv[2]
if (!destination) throw new Error('Expected fresh output directory')
const { image, main, controller } = await sandboxServices()
const script = await readFile(new URL('./sandbox-no-kvm.sh', import.meta.url), 'utf8')
await mkdir(destination)
for (const [file, contents] of Object.entries({
  image,
  'main.mjs': main,
  'controller.mjs': controller,
  'sandbox-no-kvm.sh': script.replaceAll('\r\n', '\n'),
}))
  await writeFile(join(destination, file), contents, { flag: 'wx', mode: 0o644 })
