import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { UpdateNotice, updateNoticeBytes } from '@crawlfoundry/contracts/update-notice'
import {
  erasureFileBytes,
  erasureLines,
  ErasureReceipts,
  erasureSeparator,
  parseErasureLines,
  type RecoveryReview,
} from '@crawlfoundry/contracts/recovery'
import { atomicFile } from './files.ts'
import { privateText } from './recovery-roles.ts'

export type ReceiptInput = { receipt?: string[]; 'receipt-file'?: string[] }

export function operatorInput(cmd: Record<string, unknown>) {
  if (cmd.action === 'update-notice') {
    const { notice, ...header } = cmd
    const text = JSON.stringify(UpdateNotice.parse(notice))
    if (Buffer.byteLength(text) > updateNoticeBytes) throw new Error('Update notice too large')
    return JSON.stringify(header) + erasureSeparator + text
  }
  const { erasureReceipts, ...command } = cmd
  const header = JSON.stringify(command)
  if (erasureReceipts === undefined) return header
  const lines = erasureLines(ErasureReceipts.parse(erasureReceipts))
  return lines ? header + erasureSeparator + lines : header
}

function mergedReceipts(home: string, epoch: string, additional: string[]) {
  const file = join(home, 'erasure-replay.json')
  const list = z.array(z.string().regex(/^[0-9a-f]{64}$/))
  const prior = existsSync(file)
    ? z
        .strictObject({ epoch: z.literal(epoch), receipts: list })
        .parse(JSON.parse(readFileSync(file, 'utf8'))).receipts
    : []
  return [...new Set([...prior, ...list.parse(additional)])]
}

// Check the full set before writing either the signed roles or the replay
// file. A rejected CLI argument must not overwrite a valid retry.
export function reviewedReceipts(
  home: string,
  epoch: string,
  input: ReceiptInput,
  review: RecoveryReview,
) {
  const files = input['receipt-file']
  if (files && (files.length !== 1 || input.receipt))
    throw new Error('Use one complete --receipt-file or repeated --receipt values, never both')
  const check = (lines: string) => {
    if (createHash('sha256').update(lines).digest('hex') !== review.erasureReceiptsSha256)
      throw new Error('Check the entire erasure list against erasureReceiptsSha256 before recovery')
  }
  let additional = input.receipt ?? []
  if (files) {
    const lines = privateText(files[0]!, erasureFileBytes)
    additional = parseErasureLines(lines)
    check(lines)
  }
  const receipts = ErasureReceipts.parse(mergedReceipts(home, epoch, additional))
  check(erasureLines(receipts))
  return receipts
}

// Keep the full set before replaying the first batch. In particular there
// may be no previous server to consult again after an interrupted recovery.
export function recoveryReceipts(home: string, epoch: string, additional: string[]) {
  const receipts = mergedReceipts(home, epoch, additional)
  atomicFile(join(home, 'erasure-replay.json'), JSON.stringify({ epoch, receipts }))
  return receipts
}
