import { xlsxFile, xlsxType, type Cell, type SheetColumn } from '@crawlfoundry/contracts/spreadsheet'

export type Sheet = { name: string; columns: SheetColumn[]; rows: Cell[][] }
export async function xlsx(sheets: Sheet[]) {
  const parts: BlobPart[] = []
  for await (const part of xlsxFile(sheets.map(({ rows, ...sheet }) => ({ ...sheet, pages: [rows] }))))
    parts.push(part)
  return new Blob(parts, { type: xlsxType })
}
