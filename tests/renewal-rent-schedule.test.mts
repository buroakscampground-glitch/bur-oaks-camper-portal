import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addMonthsToDate,
  addYearsToDate,
  buildContinuedRentSchedule,
  buildRenewalRentSchedule,
  hasExistingLotRentForTargetMonth,
  normalizeLotRentDueDate,
  prepareRenewalRentPayments,
  renewalInvoiceConflict,
} from '../lib/renewal-rent-schedule.ts'

test('lot rent due dates follow the first-half versus second-half contract rule', () => {
  assert.equal(normalizeLotRentDueDate('2026-05-01'), '2026-05-01')
  assert.equal(normalizeLotRentDueDate('2026-05-15'), '2026-05-01')
  assert.equal(normalizeLotRentDueDate('2026-05-16'), '2026-06-01')
  assert.equal(normalizeLotRentDueDate('2026-12-31'), '2027-01-01')
})

test('signed renewal carries the prior lot-rent schedule forward one year', () => {
  const schedule = buildContinuedRentSchedule([
    { id: 'may', invoice_type: 'Lot Rent', subtotal: 375, due_date: '2026-05-01', status: 'paid', created_at: '2026-04-01' },
    { id: 'aug', invoice_type: 'Lot Rent', subtotal: 375, due_date: '2026-08-01', status: 'paid', created_at: '2026-07-01' },
    { id: 'nov', invoice_type: 'Lot Rent', subtotal: 375, due_date: '2026-11-01', status: 'sent', created_at: '2026-10-01' },
    { id: 'feb', invoice_type: 'Lot Rent', subtotal: 375, due_date: '2027-02-01', status: 'sent', created_at: '2027-01-01' },
    { id: 'electric', invoice_type: 'Electric Bill', subtotal: 80, due_date: '2026-08-01', status: 'paid' },
    { id: 'old', invoice_type: 'Lot Rent', subtotal: 350, due_date: '2026-02-01', status: 'paid' },
  ], '2027-05-01')

  assert.deepEqual(schedule.map((installment) => [installment.sourceInvoiceId, installment.dueDate, installment.amount]), [
    ['may', '2027-05-01', 375],
    ['aug', '2027-08-01', 375],
    ['nov', '2027-11-01', 375],
    ['feb', '2028-02-01', 375],
  ])
})

test('renewal schedule preserves actual installments without copying late fees and aligns the due date', () => {
  const schedule = buildContinuedRentSchedule([{
    id: 'split-rent',
    invoice_type: 'Seasonal Lot Rent',
    subtotal: 420,
    total_due: 504,
    late_fee: 84,
    due_date: '2026-07-25',
    status: 'sent',
    invoice_items: [{ description: 'Lot Rent', quantity: 1, unit_price: 420, total: 420 }],
  }], '2027-07-25')

  assert.equal(schedule.length, 1)
  assert.equal(schedule[0].dueDate, '2027-08-01')
  assert.equal(schedule[0].amount, 420)
  assert.equal(schedule[0].items[0].total, 420)
})

test('annual schedules and leap-day contract dates carry forward to the correct first', () => {
  assert.equal(addYearsToDate('2028-02-29', 1), '2029-02-28')
  const schedule = buildContinuedRentSchedule([
    { id: 'annual', invoice_type: 'Site Rent', subtotal: 1500, due_date: '2026-10-12', status: 'paid' },
  ], '2027-10-12')
  assert.deepEqual(schedule.map((installment) => installment.dueDate), ['2027-10-01'])
})

test('saved quarterly terms always create four equal renewal payments', () => {
  const schedule = buildRenewalRentSchedule([], '2027-05-01', 'quarterly', 1500)
  assert.deepEqual(schedule.map((installment) => [installment.dueDate, installment.amount]), [
    ['2027-05-01', 375],
    ['2027-08-01', 375],
    ['2027-11-01', 375],
    ['2028-02-01', 375],
  ])
})

test('an October 1 quarterly contract stays on the January, April, and July cycle', () => {
  const schedule = buildRenewalRentSchedule([], '2026-10-01', 'quarterly', 1600)
  assert.deepEqual(schedule.map((installment) => [installment.dueDate, installment.amount]), [
    ['2026-10-01', 400],
    ['2027-01-01', 400],
    ['2027-04-01', 400],
    ['2027-07-01', 400],
  ])
})

test('standard half-and-half terms always create two equal renewal payments', () => {
  const schedule = buildRenewalRentSchedule([], '2027-05-31', 'semiannual', 1500)
  assert.deepEqual(schedule.map((installment) => [installment.dueDate, installment.amount]), [
    ['2027-06-01', 750],
    ['2027-12-01', 750],
  ])
})

test('configured annual rent replaces old dollars without changing the saved plan', () => {
  const priorInvoices = [
    { id: 'first-half', invoice_type: 'Lot Rent', subtotal: 700, due_date: '2026-05-01', status: 'paid' },
    { id: 'second-half', invoice_type: 'Lot Rent', subtotal: 700, due_date: '2026-11-01', status: 'paid' },
  ]
  const schedule = buildRenewalRentSchedule(priorInvoices, '2027-05-01', 'semiannual', 1600)
  assert.deepEqual(schedule.map((installment) => [installment.dueDate, installment.amount]), [
    ['2027-05-01', 800],
    ['2027-11-01', 800],
  ])
})

test('an incomplete old schedule cannot underbill when annual rent is missing', () => {
  const schedule = buildRenewalRentSchedule([
    { id: 'only-one', invoice_type: 'Lot Rent', subtotal: 375, due_date: '2026-05-01', status: 'paid' },
  ], '2027-05-01', 'quarterly', null)
  assert.deepEqual(schedule, [])
})

test('void and canceled rent invoices are never carried into a renewal', () => {
  const schedule = buildContinuedRentSchedule([
    { id: 'void', invoice_type: 'Lot Rent', subtotal: 750, due_date: '2026-05-01', status: 'void' },
    { id: 'canceled', invoice_type: 'Lot Rent', subtotal: 750, due_date: '2026-11-01', status: 'canceled' },
  ], '2027-05-01')
  assert.deepEqual(schedule, [])
})

test('month shifting clamps contract dates to the final valid day', () => {
  assert.equal(addMonthsToDate('2027-08-31', 6), '2028-02-29')
})

test('an existing rent installment in the target month prevents a duplicate renewal charge', () => {
  const invoices = [
    { invoice_type: 'Lot Rent', due_date: '2026-10-01', status: 'sent' },
    { invoice_type: 'Lot Rent', due_date: '2027-04-01', status: 'paid' },
    { invoice_type: 'Electric', due_date: '2026-10-10', status: 'sent' },
  ]

  assert.equal(hasExistingLotRentForTargetMonth(invoices, '2026-10-10'), true)
  assert.equal(hasExistingLotRentForTargetMonth(invoices, '2027-04-10'), true)
  assert.equal(hasExistingLotRentForTargetMonth(invoices, '2027-10-10'), false)
})

test('void rent does not block a replacement installment in the same month', () => {
  assert.equal(hasExistingLotRentForTargetMonth([
    { invoice_type: 'Lot Rent', due_date: '2027-10-01', status: 'void' },
  ], '2027-10-10'), false)
})

const rentInvoice = (due_date: string, subtotal = 375, status = 'sent') =>
  ({ invoice_type: 'Lot Rent', due_date, subtotal, status })

test('a verified quarterly cadence preserves each due date even when the anniversary would move the months', () => {
  const invoices = ['2026-07-25', '2026-10-25', '2027-01-25', '2027-04-25'].map((date) => rentInvoice(date))
  const result = prepareRenewalRentPayments(invoices, '2027-07-30', 'quarterly', 1600.01)
  assert.equal(result.reviewReason, null)
  assert.deepEqual(result.payments, [
    { dueDate: '2027-07-25', amount: 400.01 }, { dueDate: '2027-10-25', amount: 400 },
    { dueDate: '2028-01-25', amount: 400 }, { dueDate: '2028-04-25', amount: 400 },
  ])
})

test('a verified twice-yearly schedule keeps both due months instead of resetting to contract anniversary', () => {
  const invoices = ['2026-06-01', '2026-12-01'].map((date) => rentInvoice(date, 750))
  const result = prepareRenewalRentPayments(invoices, '2027-03-12', 'semiannual', 1500)
  assert.deepEqual(result.payments.map((payment) => payment.dueDate), ['2027-06-01', '2027-12-01'])
  assert.equal(result.reviewReason, null)
})

test('a quarterly ledger cannot silently convert to twice-yearly, and partial conflicting dates are held', () => {
  const invoices = ['2026-06-01', '2026-09-01', '2026-12-01', '2027-03-01'].map((date) => rentInvoice(date))
  assert.match(prepareRenewalRentPayments(invoices, '2027-06-01', 'semiannual', 1500).reviewReason || '', /twice-yearly/)
  assert.match(prepareRenewalRentPayments(invoices.slice(0, 1), '2027-03-12', 'semiannual', 1500).reviewReason || '', /prior rent due dates differ/)
})

test('prior credits preserve a posted installment and conflicting or closed bills stop any new issuance', () => {
  const schedule = prepareRenewalRentPayments([], '2027-06-01', 'semiannual', 1500).payments
  assert.equal(renewalInvoiceConflict([{ ...rentInvoice('2027-06-01', 750, 'paid'), total_due: 500 }], '2027-06-01', schedule), null)
  assert.match(renewalInvoiceConflict([rentInvoice('2027-07-01', 750)], '2027-06-01', schedule) || '', /differs/)
  assert.match(renewalInvoiceConflict([rentInvoice('2027-06-01', 750, 'void')], '2027-06-01', schedule) || '', /closed/)
  assert.match(renewalInvoiceConflict([rentInvoice('2027-06-01', 750), rentInvoice('2027-06-01', 750)], '2027-06-01', schedule) || '', /differs/)
})
