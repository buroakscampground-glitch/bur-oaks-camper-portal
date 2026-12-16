import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { buildDailyPaymentPdf, sendDailyPaymentPrint } from '../lib/daily-payment-report.ts'
import { paymentReportPrinterEmails } from '../lib/report-printer-emails.ts'

test('explicit payment report destinations take precedence over other printers', () => {
  assert.deepEqual(paymentReportPrinterEmails({
    PAYMENT_REPORT_PRINTER_EMAILS: 'first@example.com, second@example.com, FIRST@example.com',
    PUMP_OUT_SECOND_PRINTER_EMAIL: 'old@example.com',
  }), ['first@example.com', 'second@example.com'])
  assert.ok(paymentReportPrinterEmails({
    PUMP_OUT_SECOND_PRINTER_EMAIL: 'legacy@example.com',
  }).includes('legacy@example.com'))
})

function payment(index: number) {
  return {
    id: String(index),
    invoice_number: `INV-${1000 + index}`,
    invoice_type: index % 2 ? 'Quarterly Lot Rent' : 'Electric + Water/Trash',
    total_due: 25 + index,
    payment_method: index % 2 ? 'ACH / checking account' : 'Card',
    paid_at: `2026-08-31T${String(12 + (index % 10)).padStart(2, '0')}:15:00.000Z`,
    campers: { first_name: 'Test', last_name: `Camper ${index}`, lot_number: String(index + 1) },
  }
}

test('daily payment PDF paginates a clear register at twelve payments per page', async () => {
  const bytes = await buildDailyPaymentPdf(Array.from({ length: 14 }, (_, index) => payment(index)), '2026-08-31')
  const pdf = await PDFDocument.load(bytes)
  assert.equal(pdf.getPageCount(), 2)
  assert.equal(pdf.getTitle(), 'Bur Oaks Daily Payments - 2026-08-31')
})

test('daily payment PDF still creates a no-payment accountability sheet', async () => {
  const bytes = await buildDailyPaymentPdf([], '2026-08-31')
  const pdf = await PDFDocument.load(bytes)
  assert.equal(pdf.getPageCount(), 1)
})

test('the payment register prints on its own morning schedule while the office copy stays in the digest', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const config = JSON.parse(read('vercel.json')) as { crons: Array<{ path: string; schedule: string }> }
  assert.deepEqual(config.crons.filter((cron) => cron.path.startsWith('/api/cron/daily-payment-report')).map((cron) => cron.schedule),
    ['15 12 * * *', '15 13 * * *', '15 14 * * *'])
  const print = read('app/api/cron/daily-payment-report/route.ts')
  const office = read('app/api/cron/daily-morning-operations/route.ts')
  assert.match(print, /daily-payment-register-printer-/)
  assert.match(print, /if \(report\.rows\.length\) \{[\s\S]*sendDailyPaymentPrint\(email,/)
  assert.match(print, /eq\('printer_email_status', 'failed'\)/)
  assert.match(print, /office_email_status: 'skipped'/)
  assert.match(office, /payments\.pdfBytes/)
  assert.match(office, /printerRun \? \(printerRun\.printer\.sent \? 'sent' : 'failed'\) : 'skipped'/)
})

test('printer mail contains a single PDF attachment and a single destination', async (context) => {
  const env = { SENDGRID_FROM: 'office@example.com', SENDGRID_API_KEY: 'test-key' }
  const earlier = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body))
    assert.deepEqual(payload.personalizations[0].to, [{ email: 'printer@example.com' }])
    assert.deepEqual(payload.content.map((part: { type: string }) => part.type), ['text/plain'])
    assert.equal(payload.attachments.length, 1)
    assert.equal(payload.attachments[0].filename, 'bur-oaks-daily-payments-2026-08-31.pdf')
    assert.equal(payload.attachments[0].type, 'application/pdf')
    return new Response(null, { status: 202, headers: { 'x-message-id': 'test-print' } })
  })
  try {
    const result = await sendDailyPaymentPrint('printer@example.com', await buildDailyPaymentPdf([payment(1)], '2026-08-31'), '2026-08-31', 1, 26)
    assert.equal(result.sent, true)
    assert.equal(result.providerMessageId, 'test-print')
    assert.equal(fetch.mock.callCount(), 1)
  } finally {
    for (const [key, value] of Object.entries(earlier)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
