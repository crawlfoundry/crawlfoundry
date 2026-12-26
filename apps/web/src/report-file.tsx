import { renderToStaticMarkup } from 'react-dom/server'
import type { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { ReportPage } from './shared-reports-document.tsx'

// Nothing in the file reaches another address, wherever it is opened.
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"

// A finished report as one HTML document, from the component the app shows. The server saves it
// as a file or has it printed as PDF. report-page.mjs builds it and adds the styles.
export function reportDocument(report: ReportPreview, styles: string) {
  const language = report.language ?? 'de'
  return (
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang={language}>
        <head>
          <meta charSet="utf-8" />
          <meta httpEquiv="Content-Security-Policy" content={policy} />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="robots" content="noindex" />
          <title>{report.title}</title>
          <style>{styles}</style>
        </head>
        <body>
          <main className="rp-file">
            <ReportPage title={report.title} domain={report.domain} body={report} locale={language} />
          </main>
        </body>
      </html>,
    )
  )
}
