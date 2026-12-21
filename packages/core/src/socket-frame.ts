import type { Socket } from 'node:net'

// Exactly one bounded UTF-8 frame per direction. No API accepts shell flags,
// image paths, guest commands on the host or a caller-selected socket address.
export function frame(socket: Socket, signal: AbortSignal, max = 262_144) {
  return new Promise<string>((resolve, reject) => {
    const data = Buffer.alloc(max)
    let bytes = 0
    const cleanup = () => {
      socket.off('data', read).off('error', fail).off('close', fail).off('end', fail)
      signal.removeEventListener('abort', fail)
    }
    function fail() {
      cleanup()
      reject(new Error('Invalid socket frame'))
    }
    function read(chunk: Buffer) {
      const end = chunk.indexOf(10)
      if (bytes + chunk.length > max || (end >= 0 && end !== chunk.length - 1)) return fail()
      bytes += chunk.copy(data, bytes)
      if (end < 0) return
      cleanup()
      try {
        resolve(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytes - 1)))
      } catch {
        fail()
      }
    }
    socket.on('data', read).once('error', fail).once('close', fail).once('end', fail)
    signal.addEventListener('abort', fail, { once: true })
    if (signal.aborted) fail()
  })
}
