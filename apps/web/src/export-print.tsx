import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { documentFont, ExportDocument, serifFont, type ExportDocumentProps } from './export-document.tsx'

// Hands the document to the print window of the browser. It stands beside the
// app in the body and shows on paper only. The page title becomes the file name.
export function PrintDocument({
  name,
  done,
  ...document
}: ExportDocumentProps & { name: string; done: () => void }) {
  const finish = useRef(done)
  useEffect(() => {
    finish.current = done
  })
  const { font } = document.brand
  const { look } = document
  useEffect(() => {
    const page = window.document
    const title = page.title
    let active = true
    let timer = 0
    const close = () => {
      page.title = title
      // Safari reports the end while it still reads the document.
      timer = window.setTimeout(() => finish.current(), 500)
    }
    const logos = [...page.querySelectorAll<HTMLImageElement>('body > .ex-doc img')]
    Promise.allSettled([
      page.fonts.load(documentFont(font)),
      page.fonts.load('600 ' + documentFont(font)),
      ...(look === 3 ? [page.fonts.load(serifFont)] : []),
      ...logos.map((logo) => logo.decode()),
    ])
      .then(() => {
        if (!active) return
        page.title = name
        window.addEventListener('afterprint', close, { once: true })
        window.print()
      })
      .catch(() => undefined)
    return () => {
      active = false
      window.clearTimeout(timer)
      window.removeEventListener('afterprint', close)
      page.title = title
    }
  }, [font, look, name])
  return createPortal(<ExportDocument {...document} />, window.document.body)
}
