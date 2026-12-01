import assert from 'node:assert/strict'
import test from 'node:test'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createPersonalizedRenewalPdf, renewalTermDates, scheduledRenewalPdfSuffix } from '../lib/personalized-renewal-pdf.ts'
import { continueSignedRenewalRentSchedule } from '../lib/renewal-rent-schedule-service.ts'

const contractEnd = '2027-03-12'
const payments = [{ dueDate: '2027-06-01', amount: 750 }, { dueDate: '2027-12-01', amount: 750 }]
const fileUrl = `camper/renewal${scheduledRenewalPdfSuffix}`

async function billingFixture(invoices: Record<string, unknown>[] = [], documentPath = fileUrl) {
  const pdf = await createPersonalizedRenewalPdf({
    camperName: 'Test Camper', lotNumber: 'TEST', currentAgreementEnd: contractEnd, ...renewalTermDates(contractEnd),
    paymentPlan: 'semiannual', annualRent: 1500, payments,
  })
  const renewal = { id: 'term', lot_number: 'TEST', contract_end_date: contractEnd, rent_payment_plan: 'semiannual', annual_rent: 1500 }
  const invoiceItems: Record<string, unknown>[] = []
  const updates: Record<string, unknown>[] = []

  function from(table: string) {
    let inserted: Record<string, unknown> | null = null
    const query = {
      select: () => query,
      eq: () => query,
      lte: () => query,
      or: () => query,
      update: (changes: Record<string, unknown>) => { updates.push(changes); return query },
      insert: (row: Record<string, unknown> | Record<string, unknown>[]) => {
        if (table === 'invoices' && !Array.isArray(row)) {
          inserted = { ...row, id: `invoice-${invoices.length + 1}` }
          invoices.push(inserted)
        }
        if (table === 'invoice_items' && Array.isArray(row)) invoiceItems.push(...row)
        return query
      },
      order: async () => ({ error: null, data: table === 'invoices' ? [...invoices] : [] }),
      maybeSingle: async () => ({ error: null, data: table === 'season_renewals' ? renewal : { lot_number: 'TEST', rent_payment_plan: 'semiannual' } }),
      single: async () => ({ error: null, data: table === 'documents' ? { file_url: documentPath } : inserted }),
    }
    return query
  }
  const client = {
    from,
    storage: { from: () => ({ download: async () => ({ error: null, data: new Blob([new Uint8Array(pdf)]) }) }) },
  } as unknown as SupabaseClient
  const run = () => continueSignedRenewalRentSchedule({ client, camperId: 'camper', documentId: 'document', signedAt: '2027-01-15T16:00:00Z' })
  return { run, invoices, invoiceItems, updates }
}

test('signing uses the exact dates in the renewal and retrying keeps one invoice per installment', async () => {
  const fixture = await billingFixture()
  assert.equal((await fixture.run()).created, 2)
  assert.deepEqual(fixture.invoices.map((invoice) => [invoice.due_date, invoice.total_due]), [['2027-06-01', 750], ['2027-12-01', 750]])
  assert.equal((await fixture.run()).skipped, 2)
  assert.equal(fixture.invoices.length, 2)
  assert.equal(fixture.invoiceItems.length, 2)
})

test('conflicting posted invoices prevent issuance and surface office review', async () => {
  const fixture = await billingFixture([{ id: 'old', invoice_type: 'Lot Rent', due_date: '2027-09-01', subtotal: 750, status: 'sent' }])
  assert.equal((await fixture.run()).status, 'needs-rent-schedule-review')
  assert.equal(fixture.invoices.length, 1)
  assert.equal(fixture.invoiceItems.length, 0)
  assert.match(String(fixture.updates.at(-1)?.automation_error), /posted rent invoice differs/)
})

test('older signed paperwork is held when calculated dates would replace the prior cadence', async () => {
  const fixture = await billingFixture([
    { id: 'prior-june', invoice_type: 'Lot Rent', due_date: '2026-06-01', subtotal: 750, status: 'paid' },
    { id: 'prior-dec', invoice_type: 'Lot Rent', due_date: '2026-12-01', subtotal: 750, status: 'paid' },
  ], 'camper/old-Personalized-Renewal.pdf')
  assert.equal((await fixture.run()).status, 'needs-rent-schedule-review')
  assert.equal(fixture.invoices.length, 2)
  assert.equal(fixture.invoiceItems.length, 0)
})
