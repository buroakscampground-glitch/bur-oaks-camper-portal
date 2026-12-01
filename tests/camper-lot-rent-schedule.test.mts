import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCamperLotRentSchedule, rentScheduleReminderDays } from '../lib/camper-lot-rent-schedule.ts'

const camper = { id: 'camper-1', lot_number: '48C', active: true, role: 'camper', rent_payment_plan: 'semiannual' }
const term = {
  camper_id: camper.id,
  lot_number: '48C',
  contract_start_date: '2000-06-14',
  contract_end_date: '2027-06-14',
  annual_rent: '1500.00',
  rent_payment_plan: 'semiannual',
  status: 'Not Started',
}
const today = '2026-12-01'

test('shows the next installment even with a historical move-in date and no posted invoice', () => {
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, [], [], today), [
    { dueDate: '2026-12-14', amount: 750, invoiceId: null, status: 'scheduled' },
  ])
})

test('uses the posted invoice date and prevents duplicate plan reminders', () => {
  const posted = { id: 'invoice-1', invoice_type: 'Lot Rent', due_date: today, total_due: 700, status: 'open' }
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, [posted], [], today), [
    { dueDate: today, amount: 700, invoiceId: 'invoice-1', status: 'invoiced' },
  ])
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, [{ ...posted, total_due: 0, subtotal: 700, status: 'paid' }], [], today), [
    { dueDate: today, amount: 700, invoiceId: 'invoice-1', status: 'paid' },
  ])
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, [{ ...posted, status: 'void' }], [], today), [])
})

test('lists invoices for campers with no saved rent amount and skips inactive or mismatched plans', () => {
  const posted = { id: 'invoice-1', invoice_type: 'Site Rent', due_date: '2026-12-10', total_due: 625, status: 'processing' }
  assert.deepEqual(buildCamperLotRentSchedule(camper, { ...term, annual_rent: null }, [posted], [], today), [
    { dueDate: '2026-12-10', amount: 625, invoiceId: 'invoice-1', status: 'processing' },
  ])
  assert.deepEqual(buildCamperLotRentSchedule({ ...camper, active: false }, term, [posted], [], today), [])
  assert.deepEqual(buildCamperLotRentSchedule(camper, { ...term, lot_number: '49' }, [], [], today), [])
})

test('uses the 30-day and three-day Central calendar milestones', () => {
  assert.equal(rentScheduleReminderDays('2026-12-14', '2026-11-14'), 30)
  assert.equal(rentScheduleReminderDays('2026-12-14', '2026-12-11'), 3)
  assert.equal(rentScheduleReminderDays('2026-12-14', '2026-12-01'), null)
  assert.equal(rentScheduleReminderDays('2026-12-14', '2026-12-15'), null)
})

test('shows the carried December installment on a verified current twice-yearly cycle', () => {
  const history = ['2025-06-01', '2025-12-01', '2026-06-01'].map((due_date) =>
    ({ invoice_type: 'Lot Rent', due_date, subtotal: 750, status: 'paid' }))
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, history, [], today), [
    { dueDate: '2026-12-01', amount: 750, invoiceId: null, status: 'scheduled' },
  ])
})

test('conflicting posted bill months suppress guessed dates and keep real future bills', () => {
  const invoices = [
    { id: 'first', invoice_type: 'Lot Rent', due_date: '2026-09-01', subtotal: 375, status: 'paid' },
    { id: 'later', invoice_type: 'Lot Rent', due_date: '2027-03-01', subtotal: 375, total_due: 375, status: 'sent' },
  ]
  assert.deepEqual(buildCamperLotRentSchedule(camper, term, invoices, [], today), [
    { dueDate: '2027-03-01', amount: 375, invoiceId: 'later', status: 'invoiced' },
  ])
})
