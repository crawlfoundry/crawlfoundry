// Only the Windows process test loads this module. Never change the relay's
// production entry point to handle test commands.
process.stdin.setEncoding('utf8')
let input = ''
process.stdin.on('data', (part: string) => {
  input += part
})
process.stdin.once('end', () => {
  if (input !== 'stop' || !process.emit('SIGTERM', 'SIGTERM'))
    throw new Error('Missing relay shutdown handler')
})
