// One file for people and programs: PDF/A-3 with the invoice data as EN 16931 XML inside (ZUGFeRD).
// Everything comes from the frozen document, so a repeated run describes the same invoice.
import PDFDocument from 'pdfkit'
import { z } from 'zod'

const instant = z.int().positive()
const text = z.string().min(1)
const place = { street: text, postal: text, city: text }
export const InvoiceJob = z.object({
  id: z.uuid(),
  number: text,
  kind: z.enum(['invoice', 'correction', 'amendment']),
  reason: z.enum(['refund', 'refund_failed', 'dispute_lost', 'dispute_won', 'details']).nullable(),
  issuedAt: instant,
  paidAt: instant,
  method: z.enum(['online', 'bank', 'sample']),
  netCents: z.int(),
  taxCents: z.int(),
  grossCents: z.int(),
  currency: z.literal('EUR'),
  taxCase: z.enum(['domestic', 'eu_business', 'small_business']),
  rate: z.int().min(0).max(30),
  test: z.boolean(),
  parentNumber: text.nullable(),
  parentIssuedAt: instant.nullable(),
  buyer: z.object({
    kind: z.literal('business'),
    country: z.string().length(2),
    locale: z.enum(['de', 'en']),
    name: text,
    ...place,
    vatId: text.optional(),
    reference: text.optional(),
  }),
  seller: z.object({
    name: text,
    ...place,
    country: z.string().length(2),
    email: text,
    register: text.optional(),
    taxNumber: text.optional(),
    vatId: text.optional(),
  }),
})
export type InvoiceJob = z.infer<typeof InvoiceJob>
export type InvoiceAssets = { regular: Buffer; bold: Buffer; brand?: Buffer }

const words = {
  de: {
    invoice: 'Rechnung',
    correction: 'Rechnungskorrektur',
    amendment: 'Berichtigte Rechnung',
    to: 'Rechnung an',
    number: 'Rechnungsnummer',
    date: 'Rechnungsdatum',
    paid: 'Bezahlt am',
    corrected: 'Korrigiert am',
    reference: 'Ihr Zeichen',
    service: 'Leistung',
    net: 'Netto',
    vat: 'Umsatzsteuer',
    total: 'Gesamt',
    refunded: 'Erstattet',
    vatId: 'USt-IdNr.',
    taxNumber: 'Steuernummer',
    credit: (sum: string) => `Guthaben über ${sum} für Crawl Foundry`,
    creditText:
      'Vorauszahlung für die Nutzung der Online-Software: SEO-Daten, KI-Auswertungen und Website-Prüfungen. Die Leistungen werden nach und nach abgerufen.',
    refund: (sum: string) => `Korrektur von ${sum} Guthaben`,
    duty: 'Korrektur der Umsatzsteuer',
    same: 'Das Guthaben bleibt unverändert.',
    less: 'Das Guthaben wurde um diesen Betrag verringert.',
    more: 'Das Guthaben wurde um diesen Betrag wieder erhöht.',
    about: (number: string, date: string) => `Zur Rechnung ${number} vom ${date}.`,
    refundReason: 'Grund: Erstattung.',
    refund_failed: 'Grund: Die Erstattung kam nicht an. Der Betrag steht wieder als Guthaben bereit.',
    dispute_lost: 'Grund: Rückbuchung der Zahlung.',
    dispute_won: 'Grund: Die Rückbuchung wurde aufgehoben.',
    details: 'Sie ersetzt die Angaben zum Rechnungsempfänger. Beträge und Zahlung bleiben gleich.',
    reverse: 'Steuerschuldnerschaft des Leistungsempfängers',
    small: 'Steuerfrei für Kleinunternehmer nach § 19 UStG.',
    online: 'Online bezahlt. Es ist kein Betrag offen.',
    bank: 'Per Überweisung bezahlt. Es ist kein Betrag offen.',
    sample: 'Testkauf ohne Zahlung.',
    test: 'TEST',
  },
  en: {
    invoice: 'Invoice',
    correction: 'Invoice correction',
    amendment: 'Corrected invoice',
    to: 'Billed to',
    number: 'Invoice number',
    date: 'Invoice date',
    paid: 'Paid on',
    corrected: 'Corrected on',
    reference: 'Your reference',
    service: 'Service',
    net: 'Net',
    vat: 'VAT',
    total: 'Total',
    refunded: 'Refunded',
    vatId: 'VAT ID',
    taxNumber: 'Tax number',
    credit: (sum: string) => `${sum} balance for Crawl Foundry`,
    creditText:
      'Advance payment for the use of the online software: SEO data, AI analyses and website audits. The services are used over time.',
    refund: (sum: string) => `Correction of ${sum} balance`,
    duty: 'Correction of the VAT',
    same: 'The balance stays unchanged.',
    less: 'The balance was reduced by this amount.',
    more: 'The balance was increased by this amount again.',
    about: (number: string, date: string) => `Refers to invoice ${number} of ${date}.`,
    refundReason: 'Reason: refund.',
    refund_failed: 'Reason: the refund did not arrive. The amount is available as balance again.',
    dispute_lost: 'Reason: chargeback of the payment.',
    dispute_won: 'Reason: the chargeback was reversed.',
    details: 'It replaces the details of the invoice recipient. Amounts and payment stay the same.',
    reverse: 'Reverse charge: the recipient is liable for the VAT',
    small: 'Exempt from VAT for small businesses under section 19 of the German VAT Act (UStG).',
    online: 'Paid online. No amount is due.',
    bank: 'Paid by bank transfer. No amount is due.',
    sample: 'Test purchase without payment.',
    test: 'TEST',
  },
} as const

const berlin = (at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', dateStyle: 'short' }).format(at)
const amount = (cents: number) =>
  (cents < 0 ? '-' : '') +
  `${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`
const xml = (value: string) =>
  value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function invoiceData(job: InvoiceJob) {
  const { buyer, seller } = job
  // A correction of the tax alone cannot be expressed with a rate.
  if (job.netCents === 0) return null
  const w = words[buyer.locale]
  // A refund is a credit note, whose amounts are positive by definition.
  const credit = job.grossCents < 0 || (job.kind === 'correction' && job.netCents < 0)
  const type = credit ? '381' : job.kind === 'invoice' ? '380' : '384'
  const sign = credit ? -1 : 1
  const net = amount(sign * job.netCents),
    tax = amount(sign * job.taxCents),
    gross = amount(sign * job.grossCents)
  const day = (at: number) => berlin(at).replaceAll('-', '')
  const category = { domestic: 'S', eu_business: 'AE', small_business: 'E' }[job.taxCase]
  const relief =
    job.taxCase === 'eu_business' ? w.reverse : job.taxCase === 'small_business' ? w.small : null
  const e = (name: string, value: string | undefined, attributes = '') =>
    value ? `<ram:${name}${attributes}>${xml(value)}</ram:${name}>` : ''
  const address = (a: {
    street?: string | undefined
    postal?: string | undefined
    city?: string | undefined
    country: string
  }) =>
    `<ram:PostalTradeAddress>${e('PostcodeCode', a.postal)}${e('LineOne', a.street)}${e('CityName', a.city)}${e('CountryID', a.country)}</ram:PostalTradeAddress>`
  const register = (id: string | undefined, scheme: 'VA' | 'FC') =>
    id
      ? `<ram:SpecifiedTaxRegistration>${e('ID', id, ` schemeID="${scheme}"`)}</ram:SpecifiedTaxRegistration>`
      : ''
  const title =
    job.kind === 'correction'
      ? w.refund(money(Math.abs(job.netCents), buyer.locale))
      : w.credit(money(job.netCents, buyer.locale))
  return (
    `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100">` +
    '<rsm:ExchangedDocumentContext><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>' +
    `<rsm:ExchangedDocument>${e('ID', job.number)}${e('TypeCode', type)}<ram:IssueDateTime><udt:DateTimeString format="102">${day(job.issuedAt)}</udt:DateTimeString></ram:IssueDateTime>` +
    `<ram:IncludedNote>${e('Content', `${w.paid} ${berlin(job.paidAt)}`)}</ram:IncludedNote>` +
    `${relief ? `<ram:IncludedNote>${e('Content', relief)}</ram:IncludedNote>` : ''}${job.test ? '<ram:IncludedNote><ram:Content>TEST</ram:Content></ram:IncludedNote>' : ''}</rsm:ExchangedDocument>` +
    '<rsm:SupplyChainTradeTransaction><ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>1</ram:LineID></ram:AssociatedDocumentLineDocument>' +
    `<ram:SpecifiedTradeProduct>${e('Name', title)}${e('Description', job.kind === 'correction' ? (credit ? w.less : w.more) : w.creditText)}</ram:SpecifiedTradeProduct>` +
    `<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice>${e('ChargeAmount', net)}</ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>` +
    '<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">1</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>' +
    `<ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode>${e('CategoryCode', category)}${e('RateApplicablePercent', `${job.rate}.00`)}</ram:ApplicableTradeTax>` +
    `<ram:SpecifiedTradeSettlementLineMonetarySummation>${e('LineTotalAmount', net)}</ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>` +
    `<ram:ApplicableHeaderTradeAgreement>${e('BuyerReference', buyer.reference)}<ram:SellerTradeParty>${seller.vatId ? '' : e('ID', seller.taxNumber)}${e('Name', seller.name)}${e('Description', seller.register)}` +
    `${address(seller)}<ram:URIUniversalCommunication>${e('URIID', seller.email, ' schemeID="EM"')}</ram:URIUniversalCommunication>${register(seller.taxNumber, 'FC')}${register(seller.vatId, 'VA')}</ram:SellerTradeParty>` +
    `<ram:BuyerTradeParty>${e('Name', buyer.name)}${address(buyer)}${register(buyer.vatId, 'VA')}</ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement><ram:ApplicableHeaderTradeDelivery/>` +
    `<ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode><ram:SpecifiedTradeSettlementPaymentMeans>${e('TypeCode', 'ZZZ')}${e('Information', w[job.method])}</ram:SpecifiedTradeSettlementPaymentMeans>` +
    `<ram:ApplicableTradeTax>${e('CalculatedAmount', tax)}<ram:TypeCode>VAT</ram:TypeCode>${e('ExemptionReason', relief ?? undefined)}${e('BasisAmount', net)}${e('CategoryCode', category)}` +
    `${category === 'AE' ? '<ram:ExemptionReasonCode>VATEX-EU-AE</ram:ExemptionReasonCode>' : ''}${e('RateApplicablePercent', `${job.rate}.00`)}</ram:ApplicableTradeTax>` +
    `<ram:SpecifiedTradeSettlementHeaderMonetarySummation>${e('LineTotalAmount', net)}${e('TaxBasisTotalAmount', net)}${e('TaxTotalAmount', tax, ' currencyID="EUR"')}` +
    `${e('GrandTotalAmount', gross)}${e('TotalPrepaidAmount', gross)}<ram:DuePayableAmount>0.00</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>` +
    (job.parentNumber && job.parentIssuedAt
      ? `<ram:InvoiceReferencedDocument>${e('IssuerAssignedID', job.parentNumber)}<ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${day(job.parentIssuedAt)}</qdt:DateTimeString></ram:FormattedIssueDateTime></ram:InvoiceReferencedDocument>`
      : '') +
    '</ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>'
  )
}

const money = (cents: number, locale: 'de' | 'en') =>
  new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-IE', { style: 'currency', currency: 'EUR' })
    .format(cents / 100)
    .replace('-', '−')
    .replaceAll(' ', ' ')

// The PDF names its own data file, as the standard asks. The schema part describes these four fields to archives.
const field = (name: string, about: string) =>
  `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${about}</pdfaProperty:description></rdf:li>`
const described = `
<rdf:Description xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#" rdf:about="">
<pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>${field('DocumentFileName', 'name of the embedded XML invoice file')}${field('DocumentType', 'INVOICE')}${field('Version', 'version of the XML schema')}${field('ConformanceLevel', 'conformance level of the embedded data')}</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>
<rdf:Description xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" rdf:about=""><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description>
`

export async function invoicePdf(raw: InvoiceJob, assets: InvoiceAssets): Promise<Buffer> {
  const job = InvoiceJob.parse(raw)
  const { buyer, seller } = job
  const w = words[buyer.locale]
  const sum = (cents: number) => money(cents, buyer.locale)
  const date = (at: number) =>
    new Intl.DateTimeFormat(buyer.locale === 'de' ? 'de-DE' : 'en-GB', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(at)
  const country = (code: string) =>
    new Intl.DisplayNames([buyer.locale], { type: 'region' }).of(code) ?? code
  const stamp = new Date(job.issuedAt)
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    pdfVersion: '1.7',
    subset: 'PDF/A-3b',
    lang: buyer.locale,
    displayTitle: true,
    font: assets.regular,
    info: {
      Title: `${w[job.kind]} ${job.number}`,
      Author: seller.name,
      Creator: 'Crawl Foundry',
      Producer: 'Crawl Foundry',
      CreationDate: stamp,
      ModDate: stamp,
    },
  })
  const parts: Buffer[] = []
  const done = new Promise<Buffer>((resolve, reject) => {
    doc
      .on('data', (part: Buffer) => parts.push(part))
      .on('end', () => resolve(Buffer.concat(parts)))
      .on('error', reject)
  })
  doc.registerFont('r', assets.regular).registerFont('b', assets.bold)
  const glyphs = doc.font('r')._font.font
  const ink = '#17202f',
    soft = '#5a6474',
    line = '#c9d2dc',
    teal = '#0b7d72',
    left = 48,
    right = 547,
    width = right - left
  const print = doc.text.bind(doc)
  const write = (
    value: string,
    x: number,
    y: number,
    o: { w?: number; font?: 'r' | 'b'; size?: number; color?: string; align?: 'left' | 'right' } = {},
  ) => {
    // A missing sign would print an empty box on a permanent document.
    for (const sign of value)
      if (sign !== '\n' && !glyphs.hasGlyphForCodePoint(sign.codePointAt(0)!))
        throw new Error('Unprintable invoice text')
    doc
      .font(o.font ?? 'r')
      .fontSize(o.size ?? 9.5)
      .fillColor(o.color ?? ink)
    // Joined letters would lose a sign when the text is searched or copied.
    print(value, x, y, {
      width: o.w ?? width,
      align: o.align ?? 'left',
      lineGap: 2.5,
      features: { liga: false, dlig: false, calt: false },
    })
    return doc.y
  }
  const rule = (y: number, color: string, weight = 0.6) =>
    doc.moveTo(left, y).lineTo(right, y).lineWidth(weight).strokeColor(color).stroke()

  if (job.test) {
    doc.save().rotate(-24, { origin: [297, 421] })
    write(w.test, 48, 340, { size: 150, font: 'b', color: '#f0f2f4', w: 520 })
    doc.restore()
  }
  if (assets.brand) {
    doc
      .save()
      .rect(left, 46, 22, 23)
      .clip()
      .image(assets.brand, left + 22 - 25, 46 + 23 - 25 * brandRatio(assets.brand), { width: 25 })
      .restore()
  }
  write('Crawl Foundry', left + (assets.brand ? 32 : 0), 49, { font: 'b', size: 14 })
  let y = write([seller.name, seller.street, `${seller.postal} ${seller.city}`].join('\n'), 300, 46, {
    w: right - 300,
    align: 'right',
    color: soft,
  })
  rule((y = Math.max(y, 90) + 8), teal, 1.5)

  const top = (y += 24)
  const lines = [
    buyer.name,
    buyer.street,
    `${buyer.postal} ${buyer.city}`,
    buyer.country !== seller.country ? country(buyer.country) : undefined,
    buyer.vatId && `${w.vatId} ${buyer.vatId}`,
  ].filter((x): x is string => !!x)
  write(w.to, left, top, { size: 8, color: soft })
  const low = write(lines.join('\n'), left, top + 15, { w: 270 })
  y = top
  const facts: [string, string][] = [
    [w.number, job.number],
    [w.date, date(job.issuedAt)],
    [
      job.kind === 'correction' ? w.corrected : w.paid,
      date(job.kind === 'correction' ? job.issuedAt : job.paidAt),
    ],
    ...(buyer.reference ? [[w.reference, buyer.reference] as [string, string]] : []),
  ]
  for (const [name, value] of facts) {
    write(name, 340, y, { w: 90, color: soft })
    y = write(value, 430, y, { w: right - 430, align: 'right' }) + 3
  }

  y = write(w[job.kind], left, Math.max(low, y) + 26, { font: 'b', size: 17 }) + 8
  if (job.parentNumber && job.parentIssuedAt) {
    const why = job.reason === 'refund' ? w.refundReason : job.reason ? w[job.reason] : ''
    y =
      write(`${w.about(job.parentNumber, date(job.parentIssuedAt))} ${why}`, left, y, { color: soft }) +
      8
  }
  y += 10
  write(w.service, left, y, { color: soft })
  y = write(w.net, 440, y, { w: right - 440, align: 'right', color: soft }) + 5
  rule(y, line)
  y += 9
  const correction = job.kind === 'correction'
  write(sum(job.netCents), 440, y, { w: right - 440, align: 'right' })
  y = write(
    !correction
      ? w.credit(sum(job.netCents))
      : job.netCents
        ? w.refund(sum(Math.abs(job.netCents)))
        : w.duty,
    left,
    y,
    { w: 370, font: 'b' },
  )
  y =
    write(
      !correction ? w.creditText : job.netCents ? (job.netCents < 0 ? w.less : w.more) : w.same,
      left,
      y,
      { w: 370, color: soft },
    ) + 7
  rule(y, line)
  y += 9
  const row = (name: string, value: number, strong = false) => {
    const o = { align: 'right', font: strong ? 'b' : 'r', size: strong ? 12 : 9.5 } as const
    write(name, 250, y, { ...o, w: 170 })
    y = write(sum(value), 430, y, { ...o, w: right - 430 }) + 6
  }
  row(w.net, job.netCents)
  if (job.rate > 0) row(`${w.vat} ${job.rate} %`, job.taxCents)
  row(correction && job.grossCents < 0 ? w.refunded : w.total, job.grossCents, true)
  y += 8
  if (job.taxCase === 'eu_business') y = write(w.reverse, left, y, { font: 'b' }) + 8
  if (job.taxCase === 'small_business') y = write(w.small, left, y, { font: 'b' }) + 8
  if (!correction) y = write(w[job.method], left, y, { color: soft })

  rule(770, line)
  const tax = [
    seller.vatId && `${w.vatId} ${seller.vatId}`,
    seller.taxNumber && `${w.taxNumber} ${seller.taxNumber}`,
  ]
  write(
    [seller.name, ...tax, seller.email, seller.register].filter(Boolean).join('   ·   '),
    left,
    780,
    { size: 8, color: soft },
  )

  const data = invoiceData(job)
  if (data) {
    doc.file(Buffer.from(data, 'utf8'), {
      name: 'factur-x.xml',
      type: 'text/xml',
      description: 'Factur-X/ZUGFeRD invoice',
      relationship: 'Alternative',
      creationDate: stamp,
      modifiedDate: stamp,
    })
    doc.appendXML(described)
  }
  doc.end()
  return done
}
const brandRatio = (png: Buffer) => png.readUInt32BE(20) / png.readUInt32BE(16)
