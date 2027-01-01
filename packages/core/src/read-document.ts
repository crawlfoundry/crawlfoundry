import { buffer } from 'node:stream/consumers'
import { fileText } from './document-text.ts'
import { Fault } from './fault.ts'
import { prepareFileChild } from './file-child.ts'

prepareFileChild()
const bytes = await buffer(process.stdin)
try {
  const file = fileText(process.argv[2] === 'plain' ? 'file.txt' : 'file.bin', bytes)
  process.stdout.write(JSON.stringify(file))
} catch (error) {
  if (error instanceof RangeError || (error instanceof Fault && error.code === 'too_large'))
    process.exitCode = 2
  else throw error
}
