import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { createPersonalizedRenewalPdf, readPersonalizedRenewalPayments, renewalTermDates, stampPersonalizedRenewalPdf } from '../lib/personalized-renewal-pdf.ts'

test('a personalized renewal is one readable page with a site-specific annual rate', async () => {
  const dates = renewalTermDates('2027-02-01')
  const bytes = await createPersonalizedRenewalPdf({
    camperName: 'Clairice Marshall',
    lotNumber: '18',
    currentAgreementEnd: '2027-02-01',
    renewalStart: dates.renewalStart,
    renewalEnd: dates.renewalEnd,
    annualRent: 1600,
    paymentPlan: 'semiannual',
  })
  const document = await PDFDocument.load(bytes)
  assert.equal(document.getPageCount(), 1)
  assert.ok(bytes.length > 2000)
})

test('a renewal cannot be generated with a blank or zero annual rate', async () => {
  const dates = renewalTermDates('2026-10-10')
  await assert.rejects(() => createPersonalizedRenewalPdf({
    camperName: 'Clairice Marshall',
    lotNumber: 'TEMP 1',
    currentAgreementEnd: '2026-10-10',
    renewalStart: dates.renewalStart,
    renewalEnd: dates.renewalEnd,
    annualRent: 0,
    paymentPlan: 'semiannual',
  }), /annual lot rent/i)
})

test('a completed personalized renewal remains a valid one-page PDF', async () => {
  const currentAgreementEnd = '2027-02-01'
  const dates = renewalTermDates(currentAgreementEnd)
  const source = await createPersonalizedRenewalPdf({
    camperName: 'Clairice Marshall',
    lotNumber: '18',
    currentAgreementEnd,
    renewalStart: dates.renewalStart,
    renewalEnd: dates.renewalEnd,
    annualRent: 1600,
    paymentPlan: 'semiannual',
  })
  const completed = await stampPersonalizedRenewalPdf(source, {
    decision: 'renew',
    signerName: 'Clairice Marshall',
    signedAt: '2026-10-02T15:26:14.679Z',
  })
  const document = await PDFDocument.load(completed)
  assert.equal(document.getPageCount(), 1)
  assert.ok(completed.length > source.length)
})

test('a new renewal keeps its dated installments after the signature is stamped', async () => {
  const contractEnd = '2027-05-01'
  const payments = [
    { dueDate: '2027-05-01', amount: 400.01 },
    { dueDate: '2027-08-01', amount: 400 },
    { dueDate: '2027-11-01', amount: 400 },
    { dueDate: '2028-02-01', amount: 400 },
  ]
  const source = await createPersonalizedRenewalPdf({
    camperName: 'Sample Camper',
    lotNumber: 'TEST',
    currentAgreementEnd: contractEnd,
    ...renewalTermDates(contractEnd),
    annualRent: 1600.01,
    paymentPlan: 'quarterly',
    payments,
  })
  const signed = await stampPersonalizedRenewalPdf(source, { decision: 'renew', signerName: 'Sample Camper', signedAt: '2027-01-15T15:00:00Z' })
  assert.equal((await PDFDocument.load(signed)).getPageCount(), 2)
  assert.deepEqual(await readPersonalizedRenewalPayments(signed), { contractEnd, plan: 'quarterly', annualRent: 1600.01, payments })
})
