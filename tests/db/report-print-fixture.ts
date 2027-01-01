import assert from 'node:assert/strict'
import type { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { october } from '../capabilities/reports.ts'
import type { TestSystem } from '../setup.ts'

export function reportPrintFixture(t: TestSystem) {
  const jobs = async (delivery: string) => {
    const { rows } = await t.admin.query<{ job: string; mail: string }>(
      `SELECT p.job,m.id AS mail FROM app.report_print p JOIN app.mail_outbox m ON m.report_id=p.delivery
       WHERE p.delivery=$1`,
      [delivery],
    )
    assert.equal(rows.length, 1)
    return rows[0] ?? assert.fail()
  }
  const build = (page: ReportPreview) =>
    new Promise<string>((resolve) => {
      assert.equal(page.title, 'Monatsbericht')
      assert.equal(page.sections.length, october.sections.length)
      assert.ok(!JSON.stringify(page).includes('Search Console'))
      resolve('<p>Oktober</p>')
    })
  const pdf = Buffer.from('%PDF-1.7')
  const print = () => Promise.resolve({ ok: true as const, pdf })
  return { jobs, build, pdf, print }
}
