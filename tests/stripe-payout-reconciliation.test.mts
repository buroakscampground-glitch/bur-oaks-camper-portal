import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { invoiceIdsFromMetadata, isPayoutComponentTransaction, summarizePayoutRows, type StripePayoutRow } from '../lib/stripe-payout-reconciliation.ts'
import { buildStripePayoutPdf, reprintStripePayoutOnSecondEpson } from '../lib/stripe-payout-report.ts'
import { PDFDocument } from 'pdf-lib'
import { payoutPrintReservationDecision } from '../lib/stripe-payout-printing.ts'

test('reads both single and grouped invoice metadata without duplicates', () => {
  assert.deepEqual(invoiceIdsFromMetadata({ invoice_id: 'a', invoice_ids: '["a","b"]' } as any), ['a', 'b'])
  assert.deepEqual(invoiceIdsFromMetadata({ invoice_ids: 'not-json' } as any), [])
})

test('does not count the bank-transfer ledger row as a payout component', () => {
  assert.equal(isPayoutComponentTransaction({ type: 'payout' } as any), false)
  assert.equal(isPayoutComponentTransaction({ type: 'charge' } as any), true)
})

test('automatic payout printing never retries an uncertain or failed reservation', () => {
  assert.deepEqual(payoutPrintReservationDecision('sent', false), {
    action: 'skip', reason: 'This Stripe deposit already printed.',
  })
  assert.match(payoutPrintReservationDecision('running', false).reason || '', /Check the Epson printer before reprinting/)
  assert.match(payoutPrintReservationDecision('failed', false).reason || '', /manual reprint action/)
  assert.deepEqual(payoutPrintReservationDecision('failed', true), { action: 'print' })
})

test('the Stripe deposit API treats an unknown print result as verify-before-retry', () => {
  const source = readFileSync(new URL('../app/api/admin-stripe-payouts/route.ts', import.meta.url), 'utf8')
  assert.match(source, /Check the Epson printer before retrying/)
  assert.match(source, /reportOperationalFailure/)
  assert.doesNotMatch(source, /error\?\.message/)
})

test('reconciles gross payments, refunds, fees, and net payout to the penny', () => {
  const base = { sourceId: '', created: '2026-09-02T00:00:00Z', description: '', camperCheckoutFeeCents: 0, invoices: [] }
  const rows: StripePayoutRow[] = [
    { ...base, id: 'one', type: 'charge', grossCents: 50000, feeCents: -1480, netCents: 48520 },
    { ...base, id: 'two', type: 'charge', grossCents: 30000, feeCents: -900, netCents: 29100 },
    { ...base, id: 'three', type: 'refund', grossCents: -500, feeCents: 0, netCents: -500 },
  ]
  assert.deepEqual(summarizePayoutRows(rows, 77120), {
    paymentGrossCents: 80000,
    refundsCents: -500,
    adjustmentsCents: 0,
    stripeFeesCents: -2380,
    calculatedNetCents: 77120,
    payoutCents: 77120,
    differenceCents: 0,
    transactionCount: 3,
  })
})

test('creates a printable itemized deposit report', async () => {
  const rows: StripePayoutRow[] = Array.from({ length: 16 }, (_, index) => ({
    id: `txn-${index}`,
    sourceId: `pi-${index}`,
    created: '2026-09-02T13:00:00Z',
    type: 'charge',
    description: 'Camper payment',
    grossCents: 10000,
    feeCents: -320,
    netCents: 9680,
    camperCheckoutFeeCents: 0,
    invoices: [{ id: `invoice-${index}`, invoiceNumber: `INV-${index}`, invoiceType: 'Lot Rent', camper: 'Test Camper', lot: String(index + 1), amountCents: 10000 }],
  }))
  const payoutCents = rows.reduce((sum, row) => sum + row.netCents, 0)
  const bytes = await buildStripePayoutPdf({ id: 'po_test', amountCents: payoutCents, currency: 'usd', status: 'paid', created: '2026-09-02T13:00:00Z', arrivalDate: '2026-09-03T13:00:00Z', automatic: true, method: 'standard', rows, summary: summarizePayoutRows(rows, payoutCents) })
  const pdf = await PDFDocument.load(bytes)
  assert.equal(pdf.getPageCount(), 2)
})

test('a second-Epson reprint sends one PDF to only the second configured address', async (context) => {
  const settings = {
    PAYMENT_REPORT_PRINTER_EMAILS: 'first@example.com,second@example.com',
    SENDGRID_API_KEY: 'test-key',
    SENDGRID_FROM: 'office@example.com',
  }
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]))
  Object.assign(process.env, settings)
  context.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const provider = context.mock.method(globalThis, 'fetch', async (_url, request) => {
    const body = JSON.parse(String(request?.body))
    assert.deepEqual(body.personalizations[0].to, [{ email: 'second@example.com' }])
    assert.equal(body.personalizations.length, 1)
    assert.equal(body.attachments[0].type, 'application/pdf')
    return new Response(null, { status: 202 })
  })
  await reprintStripePayoutOnSecondEpson({
    id: 'po_test',
    amountCents: 0,
    currency: 'usd',
    status: 'paid',
    created: '2026-09-02T13:00:00Z',
    arrivalDate: '2026-09-03T13:00:00Z',
    automatic: true,
    method: 'standard',
    rows: [],
    summary: summarizePayoutRows([], 0),
  })
  assert.equal(provider.mock.callCount(), 1)
})
