import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { customerInvoices as invoices, type Database } from '@crawlfoundry/database'
import type { InvoiceAssets, InvoiceJob } from './customer-invoice-pdf.ts'
import { logged } from './job.ts'

// The packaged worker carries the files beside its code (tools/package.mjs),
// a checkout reads them where they belong.
async function asset(name: string, source: string) {
  try {
    return await readFile(new URL('./invoice/' + name, import.meta.url))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return readFile(new URL(source, import.meta.url))
  }
}
const font = (weight: number) => {
  const name = `geist-sans-latin-${weight}-normal.woff2`
  return asset(name, '../node_modules/@fontsource/geist-sans/files/' + name)
}
let loaded: Promise<InvoiceAssets> | undefined
export const invoiceAssets = () =>
  (loaded ??= Promise.all([
    font(400),
    font(600),
    asset('brand.png', '../../../packages/ui/src/brand.png'),
  ])
    .then(([regular, bold, brand]) => ({ regular, bold, brand }))
    .catch((error: unknown) => {
      loaded = undefined
      throw error
    }))

const mails = {
  de: {
    invoice: ['Rechnung', 'im Anhang findest du die Rechnung zu deiner Aufladung.'],
    correction: ['Rechnungskorrektur', 'im Anhang findest du die Korrektur zu deiner Rechnung.'],
    amendment: ['Berichtigte Rechnung', 'im Anhang findest du die Rechnung mit den geänderten Angaben.'],
    hello: 'Hallo,',
    where: 'In der App findest du alle Rechnungen unter Team und Guthaben im Reiter Rechnungen.',
    test: 'Das ist ein Testbeleg. Es wurde kein Geld bezahlt.',
  },
  en: {
    invoice: ['Invoice', 'the invoice for your top-up is attached.'],
    correction: ['Invoice correction', 'the correction of your invoice is attached.'],
    amendment: ['Corrected invoice', 'the invoice with the changed details is attached.'],
    hello: 'Hello,',
    where: 'In the app you find all invoices under Team and balance in the Invoices tab.',
    test: 'This is a test document. No money was paid.',
  },
} as const
export function invoiceMail({ kind, number, test, buyer, seller }: InvoiceJob) {
  const words = mails[buyer.locale]
  const [name, about] = words[kind]
  return {
    subject: `${name} ${number}`,
    text: [words.hello, about, ...(test ? [words.test] : []), words.where, seller.name].join('\r\n\r\n'),
  }
}

// One document per call. The file is stored before the mail is queued, so a
// repeated attempt sends the same document. Returns false when none was due.
export async function runInvoice(db: Database) {
  const claimed = await db.process((tx) => invoices.claim(tx))
  if (!claimed) return false
  const { InvoiceJob, invoicePdf } = await import('./customer-invoice-pdf.ts')
  const job = InvoiceJob.parse(claimed)
  const { ready } = z.object({ ready: z.boolean() }).parse(claimed)
  if (!ready) {
    const content = await invoicePdf(job, await invoiceAssets())
    await db.process((tx) => invoices.store(tx, job.id, content))
  }
  const { subject, text } = invoiceMail(job)
  const queued = await db.process((tx) => invoices.deliver(tx, db.queue, job.id, subject, text))
  // The job stays due and is tried again later.
  if (queued && 'issue' in queued) throw new Error('Mail queue is full')
  return true
}

// Writes due invoices and removes expired ones once a day. A document that
// fails is due again later and never holds back the ones behind it.
export function invoiceWorker(db: Database, interval = 10000) {
  const halt = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let purgedAt = 0
  let active: Promise<void> = Promise.resolve()
  async function step() {
    let again = true
    while (again && !halt.signal.aborted)
      try {
        again = await runInvoice(db)
      } catch (error) {
        logged('invoices.document_failed')(error)
        // The failed one waits for its next attempt. A broken database waits for the next pass.
        again = false
      }
    if (!halt.signal.aborted && Date.now() - purgedAt > 86_400_000)
      try {
        while ((await db.process((tx) => invoices.purge(tx, 100))) === 100);
        purgedAt = Date.now()
      } catch (error) {
        logged('invoices.purge_failed')(error)
      }
    if (!halt.signal.aborted) timer = setTimeout(run, interval)
  }
  const run = () => {
    active = step()
  }
  run()
  return async () => {
    halt.abort()
    clearTimeout(timer)
    await active
    clearTimeout(timer)
  }
}
