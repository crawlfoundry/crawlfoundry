import type { PlainTexts } from './prepared.ts'
// Free texts of an answer that are not marked as untrusted, with the reason (untrusted.test.ts).
const file = {
  name: 'the file name this server builds',
  url: 'an address this server builds',
}
export const plainTexts: PlainTexts = {
  'team.invoices': { 'items.number': 'a number the issuer of the invoice counts up' },
  'team.spending_export': file,
  'team.activity_export': file,
}
