// The package brings no types. Only what an invoice needs is described here.
declare module 'pdfkit' {
  import type { Readable } from 'node:stream'
  type Options = Readonly<Record<string, unknown>>
  export default class PDFDocument extends Readable {
    constructor(options: Options)
    readonly y: number
    // The current font with the glyphs of its file.
    readonly _font: { readonly font: { hasGlyphForCodePoint(code: number): boolean } }
    registerFont(name: string, source: Buffer): this
    font(name: string): this
    fontSize(size: number): this
    fillColor(color: string): this
    strokeColor(color: string): this
    lineWidth(width: number): this
    moveTo(x: number, y: number): this
    lineTo(x: number, y: number): this
    stroke(): this
    save(): this
    restore(): this
    rotate(angle: number, options: Options): this
    rect(x: number, y: number, width: number, height: number): this
    clip(): this
    image(source: Buffer, x: number, y: number, options: Options): this
    text(value: string, x: number, y: number, options: Options): this
    file(content: Buffer, options: Options): this
    appendXML(xml: string): void
    end(): void
  }
}
