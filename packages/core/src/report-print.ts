import { printBytes, type PrintResult } from '@crawlfoundry/contracts/render'
import { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { reportDelivery, type Database } from '@crawlfoundry/database'
import { reportPdfBytes } from './mail.ts'
import { reportPage } from './report-page.ts'

// A job carries only its random ID. SQL returns the public projection or a refusal.
export async function printReport(
  db: Database,
  id: string,
  print: (page: Uint8Array) => Promise<PrintResult>,
  build = reportPage,
) {
  const finish = (pdf: Uint8Array | null, reason: Parameters<typeof reportDelivery.finishPrint>[4]) =>
    db.process((tx) => reportDelivery.finishPrint(tx, db.queue, id, pdf, reason))
  const source = await reportDelivery.printSource(db, id)
  if (source == null) return
  if (source === false) return finish(null, 'not_shared')
  const report = ReportPreview.safeParse(source)
  if (!report.success) return finish(null, 'print_failed')
  const html = await build(report.data).catch(() => null)
  if (!html) return finish(null, 'print_failed')
  const page = Buffer.from(html)
  if (page.length > printBytes) return finish(null, 'too_large')
  if (!(await reportDelivery.storePage(db, id, page))) return finish(null, 'not_shared')
  const result = await print(page).catch((): PrintResult => ({ ok: false, reason: 'unavailable' }))
  if (!result.ok) return finish(null, result.reason === 'oversize' ? 'too_large' : 'print_failed')
  if (result.pdf.length > reportPdfBytes) return finish(null, 'too_large')
  if (Buffer.from(result.pdf.subarray(0, 5)).toString() !== '%PDF-') return finish(null, 'print_failed')
  return finish(result.pdf, null)
}
