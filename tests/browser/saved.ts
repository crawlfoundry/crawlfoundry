import type { Page } from 'playwright'
import { z } from 'zod'

// Readable addresses name a document by its number. The identifier of a document the
// page saves comes from the request it sends.
export async function savedId(page: Page, save: () => Promise<unknown>) {
  const request = page.waitForRequest(
    (sent) => sent.method() === 'POST' && sent.url().endsWith('/documents/save'),
  )
  await save()
  return z.object({ id: z.string() }).parse((await request).postDataJSON()).id
}
