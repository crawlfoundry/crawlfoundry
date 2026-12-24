import { z } from 'zod'
import { UpdateNotice, updateNoticeBytes } from '@crawlfoundry/contracts/update-notice'
import { erasureFileBytes, erasureSeparator, parseErasureLines } from '@crawlfoundry/contracts/recovery'

// Keep the command limit even when stdin delivers a header and receipt lines
// in one chunk. Only manual approvals and update notices accept a bounded body.
export async function readOperatorInput(stream: AsyncIterable<unknown>) {
  let header = ''
  let command: Record<string, unknown> | undefined
  const parse = () => z.record(z.string(), z.unknown()).parse(JSON.parse(header))
  let bytes = 0
  let lines: string | undefined
  for await (const chunk of stream) {
    if (typeof chunk !== 'string') throw new Error('Expected a local command')
    if (lines === undefined) {
      const end = chunk.indexOf(erasureSeparator)
      header += end < 0 ? chunk : chunk.slice(0, end)
      if (header.length > 4096) throw new Error('Expected a local command')
      if (end < 0) continue
      command = parse()
      lines = chunk.slice(end + 1)
      bytes = Buffer.byteLength(lines)
    } else {
      lines += chunk
      bytes += Buffer.byteLength(chunk)
    }
    if (command?.action === 'update-notice') {
      if (bytes > updateNoticeBytes) throw new Error('Update notice too large')
    } else if (bytes > erasureFileBytes) throw new Error('Too many erasure receipts')
  }
  const input = command ?? parse()
  if ('notice' in input) throw new Error('Expected a separate update notice')
  if ('erasureReceipts' in input) throw new Error('Expected separate erasure receipts')
  if (input.action === 'update-notice') {
    if (!lines) throw new Error('Expected a separate update notice')
    input.notice = UpdateNotice.parse(JSON.parse(lines))
    return input
  }
  if (lines !== undefined) {
    if (
      !lines ||
      !input.review ||
      (input.action !== 'resume' && input.action !== 'recover-organization')
    )
      throw new Error('Unexpected erasure receipts')
    input.erasureReceipts = parseErasureLines(lines)
  }
  return input
}
