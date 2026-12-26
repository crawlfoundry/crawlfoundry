// Reads single files of a ZIP archive from its central directory with the
// decompression of the browser. Nothing is written or executed.
const packedLimit = 8_000_000
// An archive can unpack to many times its size. Reading stops here.
const unpackedLimit = 64_000_000

async function inflate(raw: Uint8Array<ArrayBuffer>) {
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > unpackedLimit) {
      await reader.cancel()
      return undefined
    }
    parts.push(value)
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer())
}

export async function readArchive(data: ArrayBuffer, wanted: (path: string) => boolean) {
  const view = new DataView(data)
  const bytes = new Uint8Array(data)
  let end = -1
  for (let i = data.byteLength - 22; i >= Math.max(0, data.byteLength - 65557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  if (end < 0) return []
  const entries = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const files: { path: string; text: string }[] = []
  for (let n = 0; n < entries && at + 46 <= data.byteLength; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) break
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extra = view.getUint16(at + 30, true)
    const comment = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + extra + comment
    if (!wanted(path) || size > packedLimit) continue
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const raw = bytes.slice(start, start + size)
    const content = method === 0 ? raw : method === 8 ? await inflate(raw) : undefined
    if (content) files.push({ path, text: new TextDecoder().decode(content) })
  }
  return files
}
