import { Readable } from 'node:stream'
import type { Context } from 'hono'

// A finished file in bytes, read part by part as the client takes it. respondDownload in
// transport.ts does the same for text and can take this over.
export function respondFile(
  c: Context,
  { name, type, body }: { name: string; type: string; body: AsyncIterable<Uint8Array> },
): Response {
  return c.body(Readable.toWeb(Readable.from(body)) as ReadableStream<Uint8Array>, 200, {
    'Content-Type': type,
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  })
}
