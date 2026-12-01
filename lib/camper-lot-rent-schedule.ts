import type { SupabaseClient } from '@supabase/supabase-js'
import { hasAccountPolicy, loadActiveAccountPolicies, type AccountPolicy } from './account-policies.ts'
import { isOperationalCamper } from './camper-records.ts'
import { daysUntilDate, FIRST_INVOICE_NOTICE_DAYS, todayInCentral } from './invoice-reminder-schedule.ts'
import { invoiceRecordedTotal, isInvoiceClosed, isInvoicePaid } from './invoice-balance.ts'
import { addYearsToDate, isLotRentInvoice, normalizeLotRentDueDate, normalizeRentPaymentPlan, prepareRenewalRentPayments, type PriorLotRentInvoice } from './renewal-rent-schedule.ts'
import { rentPaymentBreakdown } from './rent-payment-summary.ts'

export type LotRentScheduleEntry = {
  dueDate: string
  amount: number
  invoiceId: string | null
  status: 'scheduled' | 'invoiced' | 'processing' | 'paid'
}

type RentCamper = { id: string; lot_number?: unknown; active?: boolean | null; role?: unknown; rent_payment_plan?: unknown }
type RentInvoice = PriorLotRentInvoice & { camper_id?: unknown }
type RentTerm = {
  camper_id: string
  lot_number: string | null
  contract_start_date: string | null
  contract_end_date: string | null
  annual_rent: number | string | null
  rent_payment_plan: string | null
  status: string | null
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/

export function rentScheduleReminderDays(dueDate: string, today: string) {
  const days = daysUntilDate(dueDate, today)
  if (days === FIRST_INVOICE_NOTICE_DAYS || days === 3) return days
  return null
}

export function hasRentInvoiceForInstallment(invoices: RentInvoice[], dueDate: string) {
  const plannedMonth = dueDate.slice(0, 7)
  const normalizedMonth = normalizeLotRentDueDate(dueDate).slice(0, 7)
  return invoices.some((invoice) => {
    const invoiceDate = String(invoice.due_date || '')
    if (!isLotRentInvoice(invoice) || !dateOnly.test(invoiceDate)) return false
    const month = invoiceDate.slice(0, 7)
    // Paid, voided and canceled rows also supersede a predicted installment.
    return month === plannedMonth || month === normalizedMonth
  })
}

export function buildCamperLotRentSchedule(
  camper: RentCamper,
  term: RentTerm | undefined,
  invoices: RentInvoice[],
  policies: AccountPolicy[],
  today = todayInCentral(),
): LotRentScheduleEntry[] {
  if (camper.active === false || !isOperationalCamper(camper) ||
    hasAccountPolicy(policies, 'billing_disabled', camper, today) ||
    hasAccountPolicy(policies, 'lot_rent_exempt', camper, today)) return []

  const rentInvoices = invoices.filter(isLotRentInvoice)
  const entries: LotRentScheduleEntry[] = rentInvoices.flatMap((invoice) => {
    const dueDate = String(invoice.due_date || '')
    if (!invoice.id || !dateOnly.test(dueDate) || dueDate < today || isInvoiceClosed({ status: String(invoice.status || '') })) return []
    const status = String(invoice.status || '').toLowerCase()
    const balance = { status, total_due: Number(invoice.total_due || 0), subtotal: Number(invoice.subtotal || 0), late_fee: Number(invoice.late_fee || 0) }
    return [{
      dueDate,
      amount: invoiceRecordedTotal(balance),
      invoiceId: invoice.id,
      status: status === 'processing' ? 'processing' : isInvoicePaid({ status }) ? 'paid' : 'invoiced',
    }]
  })
  const end = term?.contract_end_date || ''
  const sameLot = String(term?.lot_number || '').trim().toUpperCase() === String(camper.lot_number || '').trim().toUpperCase()
  const termStatus = String(term?.status || '').trim().toLowerCase()
  if (term && sameLot && dateOnly.test(end) && end > today && termStatus !== 'camper leaving') {
    const anniversary = addYearsToDate(end, -1)
    // Some imported start dates are the original move-in, several seasons before this term.
    const currentStart = term.contract_start_date && term.contract_start_date >= anniversary && term.contract_start_date < end && dateOnly.test(term.contract_start_date)
      ? term.contract_start_date
      : anniversary
    const plan = normalizeRentPaymentPlan(term.rent_payment_plan || camper.rent_payment_plan)
    const startMonth = currentStart.slice(0, 7)
    const endMonth = end.slice(0, 7)
    const priorStart = addYearsToDate(currentStart, -1).slice(0, 7)
    const hasEarlierRent = rentInvoices.some((invoice) => {
      const month = String(invoice.due_date || '').slice(0, 7)
      return month >= priorStart && month < startMonth
    })
    const original = rentPaymentBreakdown(term.annual_rent, plan, currentStart)?.payments || []
    const currentBills = rentInvoices.filter((invoice) => {
      const month = String(invoice.due_date || '').slice(0, 7)
      return month >= startMonth && month < endMonth && !isInvoiceClosed({ status: String(invoice.status || '') })
    })
    const proposed = hasEarlierRent
      ? prepareRenewalRentPayments(rentInvoices, currentStart, plan, Number(term.annual_rent)).payments
      : currentBills.every((invoice) => original.some((payment) => hasRentInvoiceForInstallment([invoice], payment.dueDate))) ? original : []
    // Renewal offers are represented by their real invoice dates once signed.
    // The current-term estimate can only supplement a consistent ledger.
    for (const part of proposed) {
      if (part.dueDate < today || part.dueDate >= end || hasRentInvoiceForInstallment(rentInvoices, part.dueDate)) continue
      entries.push({ dueDate: part.dueDate, amount: part.amount, invoiceId: null, status: 'scheduled' })
    }
  }
  return entries.sort((left, right) => left.dueDate.localeCompare(right.dueDate))
}

export async function loadCamperLotRentSchedules(
  client: SupabaseClient,
  campers: RentCamper[],
  invoices: RentInvoice[],
  today = todayInCentral(),
  suppliedPolicies?: AccountPolicy[],
) {
  if (!campers.length) return new Map<string, LotRentScheduleEntry[]>()
  const [{ data, error }, policies] = await Promise.all([
    client.from('season_renewals')
      .select('camper_id,lot_number,contract_start_date,contract_end_date,annual_rent,rent_payment_plan,status')
      .in('camper_id', campers.map((camper) => camper.id))
      .order('contract_end_date', { ascending: false, nullsFirst: false }),
    suppliedPolicies ?? loadActiveAccountPolicies(client, today),
  ])
  if (error) throw error
  const terms = (data || []) as RentTerm[]
  const grouped = new Map<string, RentInvoice[]>()
  for (const invoice of invoices.filter(isLotRentInvoice)) {
    const id = String(invoice.camper_id || '')
    const items = grouped.get(id) || []
    items.push(invoice)
    grouped.set(id, items)
  }
  return new Map(campers.map((camper) => [
    camper.id,
    buildCamperLotRentSchedule(camper, terms.find((term) => term.camper_id === camper.id &&
      String(term.lot_number || '').trim().toUpperCase() === String(camper.lot_number || '').trim().toUpperCase()), grouped.get(camper.id) || [], policies, today),
  ]))
}
