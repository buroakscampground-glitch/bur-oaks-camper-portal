import { rentPaymentBreakdown } from './rent-payment-summary.ts'
import { addMonthsToDate, addYearsToDate, isLotRentInvoice, normalizeLotRentDueDate, type RentPaymentPlan } from './renewal-rent-schedule.ts'

export const projectionMonths = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

export type ProjectionSite = {
  lotNumber: string
  camperIds: string[]
  annualLotRent: number
  lotRentExempt?: boolean
  rentPaymentPlan?: RentPaymentPlan | null
  camperSinceDate?: string | null
}

export type ProjectionReading = {
  camper_id?: string | null
  reading_date?: string | null
  kwh_used?: number | string | null
  amount_due?: number | string | null
}

export type ProjectionInvoice = {
  camper_id?: string | null
  invoice_type?: string | null
  due_date?: string | null
  created_at?: string | null
  total_due?: number | string | null
  subtotal?: number | string | null
  late_fee?: number | string | null
  status?: string | null
  paid_at?: string | null
}

export type ProjectionRenewal = {
  camper_id?: string | null
  lot_number?: string | null
  contract_end_date?: string | null
  contract_start_date?: string | null
  rent_payment_plan?: string | null
  annual_rent?: number | string | null
  signed_document?: { signed_at?: string | null; signature_status?: string | null } | null
  status?: string | null
}

export type MonthlyIncomeProjection = {
  monthIndex: number
  label: string
  lotRent: number
  association: number
  electric: number
  total: number
  grossLotRent: number
  grossAssociation: number
  grossElectric: number
  grossTotal: number
  actualLotRent: number
  actualAssociation: number
  actualElectric: number
  actualTotal: number
  variance: number
  postedLotRent: number
  estimatedLotRent: number
  continuingLotRent: number
  assumedTimingLotRent: number
  postedAssociation: number
  postedOpenBalance: number
}

type ProjectionOptions = {
  sites: ProjectionSite[]
  readings: ProjectionReading[]
  invoices: ProjectionInvoice[]
  renewals?: ProjectionRenewal[]
  associationFee: number
  fallbackAssociationMonth: number
  projectionYear?: number
  lotRentTiming?: 'scheduled' | 'continuing' | 'contract' | 'spread' | 'history'
  asOfDate?: string | Date
}

function average(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

type WeightedValue = { value: number; weight: number }

function weightedAverage(values: WeightedValue[]) {
  const totalWeight = values.reduce((sum, item) => sum + item.weight, 0)
  return totalWeight
    ? values.reduce((sum, item) => sum + item.value * item.weight, 0) / totalWeight
    : 0
}

function invoiceCategory(invoiceType: unknown): 'lotRent' | 'association' | 'electric' | null {
  const type = String(invoiceType || '').toLowerCase()
  if (type.includes('association')) return 'association'
  if (type.includes('electric')) return 'electric'
  if (type.includes('rent')) return 'lotRent'
  return null
}

function safeDate(value?: string | null) {
  if (!value) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function recordMonth(value?: string | null) {
  if (!value) return null
  const match = String(value).match(/^\d{4}-(\d{2})/)
  if (match) {
    const month = Number(match[1]) - 1
    return month >= 0 && month <= 11 ? month : null
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.getMonth()
}

function latestBillingInvoice(invoices: ProjectionInvoice[], camperIds: Set<string>, matcher: (type: string) => boolean) {
  const matching = invoices
    .filter((invoice) => camperIds.has(String(invoice.camper_id || '')) && matcher(String(invoice.invoice_type || '').toLowerCase()))
    .filter((invoice) => recordMonth(invoice.due_date || invoice.created_at) !== null)
    .sort((a, b) => String(b.due_date || b.created_at || '').localeCompare(String(a.due_date || a.created_at || '')))

  return matching[0]
}

function normalizeLot(value: unknown) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

const closedInvoiceStatuses = new Set(['cancelled', 'canceled', 'void', 'refunded'])
const endingTenancyStatuses = new Set(['camper leaving', 'campground not renewing', 'lease canceled', 'lease cancelled'])

function continuesUntil(renewal?: ProjectionRenewal) {
  return endingTenancyStatuses.has(String(renewal?.status || '').trim().toLowerCase())
    ? renewal?.contract_end_date || '' : null
}

function continuingRentPlan(site: ProjectionSite, invoices: ProjectionInvoice[], renewal: ProjectionRenewal | undefined, year: number) {
  if (site.rentPaymentPlan === null) return { installments: [], assumedTiming: false, review: 'Active camper records disagree about the saved payment plan.' }
  const end = continuesUntil(renewal)
  if (end !== null && end < `${year}-01-01`) return { installments: [], assumedTiming: false, review: null }

  const plan = site.rentPaymentPlan || 'semiannual'
  const spacing = plan === 'quarterly' ? 3 : 6
  const history = invoices.filter((invoice) => {
    const date = invoice.due_date || ''
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && (recordMonth(date) !== null) &&
      date >= `${year - 2}-01-01` && date < `${year + 1}-01-01` &&
      (!site.camperSinceDate || date.slice(0, 7) >= site.camperSinceDate.slice(0, 7)) &&
      !closedInvoiceStatuses.has(String(invoice.status || '').trim().toLowerCase())
  }).sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
  const principal = (invoice: ProjectionInvoice) => Math.round(100 * (Number(invoice.subtotal) ||
    (Number(invoice.total_due || 0) - Number(invoice.late_fee || 0))))
  const phases = (bills: ProjectionInvoice[]) => new Set(bills.map((invoice) => Number(recordMonth(invoice.due_date)) % spacing))
  const rate = renewal?.rent_payment_plan === plan && Number(renewal.annual_rent) > 0 ? Number(renewal.annual_rent) : site.annualLotRent
  const principalValues = new Set(history.map(principal))
  const priorAmount = [...principalValues][0] || 0
  const repeating = history.some((invoice, index) => index > 0 && invoice.due_date?.slice(0, 7) ===
    addMonthsToDate(String(history[index - 1].due_date), spacing).slice(0, 7))
  const historicalRate = repeating && principalValues.size === 1 && priorAmount > 0 ? priorAmount * (12 / spacing) / 100 : 0
  const assumedRate = !(rate > 0) && !historicalRate
  const breakdown = rentPaymentBreakdown(rate > 0 ? rate : historicalRate || 1500, plan)!
  const amounts = new Set(breakdown.payments.map((payment) => Math.round(payment.amount * 100)))
  const matching = history.filter((invoice) => amounts.has(principal(invoice)))
  const renewalMonth = String(renewal?.contract_end_date || '').slice(0, 7)
  const signed = renewal?.signed_document?.signature_status === 'signed' && renewal?.rent_payment_plan === plan && renewalMonth
    ? matching.filter((bill) => bill.due_date! >= `${renewalMonth}-01` && bill.due_date! < addMonthsToDate(`${renewalMonth}-01`, 12)) : []
  const signedComplete = signed.length === breakdown.count && phases(signed).size === 1
  const matchingPhase = phases(matching)
  const prior = history.filter((invoice) => invoice.due_date?.startsWith(`${year - 1}-`))
  const priorPhase = phases(prior)
  const continuingPrior = !signedComplete && priorPhase.size === 1
  const priorMatchesRate = continuingPrior && prior.some((invoice) => amounts.has(principal(invoice)))
  const assumedTiming = !signedComplete && (continuingPrior ? !priorMatchesRate : priorPhase.size > 1 || matchingPhase.size !== 1)
  const fallback = normalizeLotRentDueDate(renewal?.contract_end_date || site.camperSinceDate || `${year}-01-01`)
  const anchor = signedComplete ? Number(recordMonth(signed[0].due_date)) % spacing
    : continuingPrior ? [...priorPhase][0] : matchingPhase.size === 1 ? [...matchingPhase][0] : Number(recordMonth(fallback)) % spacing
  const basis = signedComplete ? signed : continuingPrior ? prior : matchingPhase.size === 1 ? matching : []
  const datesByMonth = new Map(basis.map((invoice) => [recordMonth(invoice.due_date), String(invoice.due_date)]))
  const anchorDate = basis[0]?.due_date
  const firstMonth = site.camperSinceDate?.slice(0, 7)
  const firstRecordedDueDate = firstMonth ? basis.find((invoice) => invoice.due_date?.startsWith(firstMonth))?.due_date : null
  const start = firstRecordedDueDate || (site.camperSinceDate ? normalizeLotRentDueDate(site.camperSinceDate) : '')
  const installments = breakdown.payments.map((payment, index) => {
    const month = anchor + index * spacing
    const recorded = datesByMonth.get(month)
    const dueDate = recorded ? addYearsToDate(recorded, year - Number(recorded.slice(0, 4)))
      : anchorDate ? addMonthsToDate(anchorDate, (year - Number(anchorDate.slice(0, 4))) * 12 + month - Number(recordMonth(anchorDate)))
      : `${year}-${String(month + 1).padStart(2, '0')}-01`
    return { dueDate, amount: payment.amount }
  }).filter((payment) => (!start || payment.dueDate >= start) && (end === null || payment.dueDate <= end))
  const review = assumedRate ? 'Annual rate missing. Budget uses $1,500.'
    : continuingPrior && !priorMatchesRate ? 'The budget keeps the recorded prior-year payment month. Confirm the other installments against the saved plan.'
    : priorPhase.size > 1 && !signedComplete ? 'Prior bills fall into conflicting payment months. Verify the saved plan before using estimated dates.'
    : assumedTiming ? 'Budget uses the lease or move-in anniversary because the installment months need confirmation.'
    : !rate ? 'Budget annualizes recurring billed installments.' : null
  return { installments, assumedTiming, review }
}

type RentEstimate = { dueDate: string; amount: number; source: 'saved rate' | 'previously billed rate' }

function estimateUnpostedRent(
  site: ProjectionSite,
  invoices: ProjectionInvoice[],
  renewal: ProjectionRenewal | undefined,
  year: number,
): { installments: RentEstimate[]; review: string | null } {
  const contractEnd = renewal?.contract_end_date || ''
  const ending = ['camper leaving', 'campground not renewing'].includes(String(renewal?.status || '').trim().toLowerCase())
  const endYear = Number(contractEnd.slice(0, 4))
  const omit = (review: string | null) => ({ installments: [], review })
  if (ending && endYear < year) return omit(null)
  if (site.rentPaymentPlan === null) return omit('Camper records disagree about the saved plan.')

  const breakdown = rentPaymentBreakdown(site.annualLotRent, site.rentPaymentPlan)
  const count = site.rentPaymentPlan === 'quarterly' ? 4 : 2
  const spacing = 12 / count
  const savedAmounts = breakdown?.payments.map((payment) => Math.round(payment.amount * 100)) || []
  const byDueYear = (dueYear: number) => invoices.filter((invoice) =>
    /^\d{4}-\d{2}-\d{2}$/.test(invoice.due_date || '') && Number(invoice.due_date?.slice(0, 4)) === dueYear)
  const isClosed = (invoice: ProjectionInvoice) => closedInvoiceStatuses.has(String(invoice.status || '').trim().toLowerCase())
  const principal = (invoice: ProjectionInvoice) => Math.round(100 *
    (Number(invoice.subtotal) || (Number(invoice.total_due) - Number(invoice.late_fee || 0))))
  const signed = renewal?.status === 'Renewing' && renewal.signed_document?.signature_status === 'signed'
  if (signed && renewal?.signed_document?.signed_at && renewal.rent_payment_plan && renewal.annual_rent) {
    if (renewal.rent_payment_plan !== site.rentPaymentPlan) return omit('The signed renewal and the saved payment plan disagree.')
    // A camper can sign ahead of the next term. The rent window follows the
    // agreed renewal date and may cross January 1.
    const signedStart = normalizeLotRentDueDate(contractEnd || renewal.signed_document.signed_at.slice(0, 10))
    const signedEnd = addYearsToDate(signedStart, 1)
    if (signedStart && signedStart < `${year + 1}-01-01` && signedEnd > `${year}-01-01`) {
      const signedTerms = rentPaymentBreakdown(renewal.annual_rent, renewal.rent_payment_plan)
      const signedBills = invoices.filter((invoice) => !isClosed(invoice) && invoice.due_date &&
        invoice.due_date >= signedStart && invoice.due_date < signedEnd)
        .sort((left, right) => String(left.due_date).localeCompare(String(right.due_date)))
      const complete = signedTerms?.payments.length === signedBills.length && signedBills.every((invoice, index) =>
        principal(invoice) === Math.round(signedTerms.payments[index].amount * 100) &&
        invoice.due_date?.slice(0, 7) === addMonthsToDate(String(signedBills[0].due_date), index * spacing).slice(0, 7))
      return omit(complete ? null : 'Check the signed term against its posted rent installments.')
    }
  }
  const phaseOf = (invoice: ProjectionInvoice) => (recordMonth(invoice.due_date) ?? -1) % spacing
  const current = byDueYear(year)
  const posted = current.filter((invoice) => !isClosed(invoice))
  const postedMonths = new Set(posted.map((invoice) => recordMonth(invoice.due_date)))
  if (postedMonths.size !== posted.length || new Set(posted.map(phaseOf)).size > 1 || posted.some((invoice) => phaseOf(invoice) < 0)) {
    return omit('Posted due dates disagree with the saved payment plan.')
  }
  if (posted.length === count && savedAmounts.length && posted.every((invoice) => savedAmounts.includes(principal(invoice)))) {
    return omit(null)
  }

  const prior = byDueYear(year - 1).filter((invoice) => !isClosed(invoice))
  const history = [...prior, ...posted].sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
  if (new Set(history.map(phaseOf)).size > 1 || history.some((invoice) => phaseOf(invoice) < 0) ||
      new Set(history.map((invoice) => invoice.due_date?.slice(0, 7))).size !== history.length) {
    return omit('Recorded rent dates disagree with the saved payment plan.')
  }
  const firstYearStart = site.rentPaymentPlan !== 'quarterly' && site.camperSinceDate === renewal?.contract_start_date &&
    site.camperSinceDate?.startsWith(`${year}-`) ? normalizeLotRentDueDate(site.camperSinceDate) : ''
  if (!history.length && !firstYearStart) return omit('No prior rent invoice or verified new-camper start date.')

  const recordedAmounts = new Set(history.map(principal))
  const recordedAmount = [...recordedAmounts][0] || 0
  const confirmedSpacing = history.some((invoice, index) => index > 0 &&
    invoice.due_date?.slice(0, 7) === addMonthsToDate(String(history[index - 1].due_date), spacing).slice(0, 7))
  const matchesSavedRate = savedAmounts.length > 0 && history.every((invoice) => savedAmounts.includes(principal(invoice)))
  const singleKnownQuarter = site.rentPaymentPlan === 'quarterly' && renewal?.rent_payment_plan === 'quarterly' &&
    history.length === 1 && prior.length === 1 && recordedAmount > 0 && savedAmounts.some((amount) => amount >= recordedAmount)
  const repeatsRecordedRate = confirmedSpacing && recordedAmounts.size === 1 && recordedAmount > 0
  if (!matchesSavedRate && !repeatsRecordedRate && !singleKnownQuarter) {
    return omit('The installment amount and saved annual rate do not establish a recurring schedule.')
  }

  const phase = history.length ? phaseOf(history[0]) : recordMonth(firstYearStart)! % spacing
  const dueDatesByMonth = new Map(history.map((invoice) => [recordMonth(invoice.due_date), String(invoice.due_date)]))
  const recordedDays = new Set(history.map((invoice) => String(invoice.due_date).slice(8)))
  const recurringDay = history.length ? (recordedDays.size === 1 ? [...recordedDays][0] : '') : firstYearStart.slice(8)
  const dates = Array.from({ length: count }, (_, index) => {
    const month = phase + index * spacing
    const exactDate = dueDatesByMonth.get(month)
    const firstOfMonth = `${year}-${String(month + 1).padStart(2, '0')}-01`
    if (firstYearStart && firstOfMonth < firstYearStart) return null
    if (postedMonths.has(month) || (ending && year === endYear && month >= Number(contractEnd.slice(5, 7)) - 1)) return null
    if (!matchesSavedRate && singleKnownQuarter && !exactDate) return null
    // Starting from the same day in the prior year preserves actual due days and clamps leap days.
    const dueDate = exactDate ? addYearsToDate(exactDate, year - Number(exactDate.slice(0, 4)))
      : recurringDay ? addYearsToDate(`${year - 1}-${firstOfMonth.slice(5, 8)}${recurringDay}`, 1) : ''
    return { month, dueDate }
  }).filter((date) => date !== null)

  const closedMonths = new Set(current.filter(isClosed).map((invoice) => recordMonth(invoice.due_date)))
  const usableDates = dates.filter((date) => date.dueDate && !closedMonths.has(date.month))

  const remainingAmounts = matchesSavedRate ? [...savedAmounts] : Array<number>(count).fill(recordedAmount)
  for (const invoice of posted) {
    const amountIndex = remainingAmounts.indexOf(principal(invoice))
    if (amountIndex < 0) return omit('Posted rent amounts do not match the documented installments.')
    remainingAmounts.splice(amountIndex, 1)
  }
  return {
    installments: usableDates.map(({ dueDate }, index) => ({
      dueDate, amount: remainingAmounts[index] / 100, source: matchesSavedRate ? 'saved rate' : 'previously billed rate',
    })),
    review: dates.length > usableDates.length ? 'A due day is unverified or its earlier invoice was closed.'
      : !matchesSavedRate && singleKnownQuarter ? 'Only the same-month quarterly installment carries forward. Other dates and the current rate need confirmation.'
      : !matchesSavedRate ? 'Check the annual rate. The forecast uses the last recurring billed amount.' : null,
  }
}

export function buildIncomeProjection(options: ProjectionOptions) {
  const {
    sites,
    readings,
    invoices,
    renewals = [],
    associationFee,
    fallbackAssociationMonth,
    projectionYear = new Date().getFullYear(),
    lotRentTiming = 'scheduled',
    asOfDate = new Date(),
  } = options

  const months: MonthlyIncomeProjection[] = projectionMonths.map((label, monthIndex) => ({
    monthIndex,
    label,
    lotRent: 0,
    association: 0,
    electric: 0,
    total: 0,
    grossLotRent: 0,
    grossAssociation: 0,
    grossElectric: 0,
    grossTotal: 0,
    actualLotRent: 0,
    actualAssociation: 0,
    actualElectric: 0,
    actualTotal: 0,
    variance: 0,
    postedLotRent: 0,
    estimatedLotRent: 0,
    continuingLotRent: 0,
    assumedTimingLotRent: 0,
    postedAssociation: 0,
    postedOpenBalance: 0,
  }))

  const siteByCamper = new Map<string, string>()
  for (const site of sites) {
    for (const camperId of site.camperIds) siteByCamper.set(String(camperId), site.lotNumber)
  }

  const readingValues = new Map<string, WeightedValue[]>()
  const allSiteValues = new Map<string, WeightedValue[]>()
  const readingYears = new Set<string>()
  const siteReadingPeriodTotals = new Map<string, { lotNumber: string; month: number; year: number; amount: number; kwh: number }>()
  let electricReadingsLearned = 0
  let electricKwhLearned = 0
  for (const reading of readings) {
    const lotNumber = siteByCamper.get(String(reading.camper_id || ''))
    const month = recordMonth(reading.reading_date)
    const amount = Number(reading.amount_due || 0)
    const rawKwh = Number(reading.kwh_used || 0)
    const kwh = Number.isFinite(rawKwh) ? Math.max(0, rawKwh) : 0
    if (!lotNumber || month === null || !Number.isFinite(amount) || amount < 0) continue
    const readingPeriod = String(reading.reading_date || '').slice(0, 10) || `month-${month}`
    const periodKey = `${lotNumber}:${readingPeriod}`
    const current = siteReadingPeriodTotals.get(periodKey)
    siteReadingPeriodTotals.set(periodKey, {
      lotNumber,
      month,
      year: Number(String(reading.reading_date || '').slice(0, 4)),
      amount: Number(((current?.amount || 0) + amount).toFixed(2)),
      kwh: Number(((current?.kwh || 0) + kwh).toFixed(2)),
    })
    electricReadingsLearned += 1
    electricKwhLearned += kwh
    if (reading.reading_date) readingYears.add(String(reading.reading_date).slice(0, 4))
  }

  const latestElectricYear = Math.max(
    ...[...siteReadingPeriodTotals.values()].map((period) => period.year).filter(Number.isFinite),
    0,
  )
  for (const period of siteReadingPeriodTotals.values()) {
    const key = `${period.lotNumber}:${period.month}`
    // Each newer season carries twice the influence of the season before it.
    // This lets the forecast adapt to changing usage without allowing one new
    // meter reading to erase the campground's longer seasonal pattern.
    const age = Math.max(0, latestElectricYear - period.year)
    const weightedAmount = { value: period.amount, weight: 2 ** (1 - age) }
    readingValues.set(key, [...(readingValues.get(key) || []), weightedAmount])
    allSiteValues.set(period.lotNumber, [...(allSiteValues.get(period.lotNumber) || []), weightedAmount])
  }

  const learningByCategory = {
    lotRent: { paidAmount: 0, matureUnpaidAmount: 0, paidCount: 0, matureUnpaidCount: 0 },
    association: { paidAmount: 0, matureUnpaidAmount: 0, paidCount: 0, matureUnpaidCount: 0 },
    electric: { paidAmount: 0, matureUnpaidAmount: 0, paidCount: 0, matureUnpaidCount: 0 },
  }
  const asOf = safeDate(asOfDate instanceof Date ? asOfDate.toISOString() : asOfDate) || new Date()
  const matureBefore = new Date(asOf.getTime() - 45 * 24 * 60 * 60 * 1000)
  let processingIncome = 0
  let paymentsLearned = 0
  let scheduledRentInvoices = 0
  const scheduledRentSiteIds = new Set<string>()
  const previousYearRent = { amount: 0, firstDue: '', lastDue: '' }
  const rentInvoicesBySite = new Map<string, ProjectionInvoice[]>()
  let postedAssociationInvoices = 0
  for (const invoice of invoices) {
    const lot = siteByCamper.get(String(invoice.camper_id || ''))
    if (!lot) continue
    if (isLotRentInvoice(invoice)) {
      const rentInvoices = rentInvoicesBySite.get(lot) || []
      rentInvoices.push(invoice)
      rentInvoicesBySite.set(lot, rentInvoices)
    }
    const amount = Number(invoice.total_due || 0)
    const status = String(invoice.status || '').toLowerCase()
    const category = invoiceCategory(invoice.invoice_type)
    if (!category || !Number.isFinite(amount) || amount < 0 || closedInvoiceStatuses.has(status)) continue
    const dueMonth = recordMonth(invoice.due_date)
    const dueYear = Number(String(invoice.due_date || '').slice(0, 4))
    if (dueMonth !== null && dueYear === projectionYear) {
      if (category === 'lotRent') {
        months[dueMonth].postedLotRent += amount
        scheduledRentInvoices += 1
        scheduledRentSiteIds.add(lot)
      } else if (category === 'association') {
        months[dueMonth].postedAssociation += amount
        postedAssociationInvoices += 1
      }
      if (category !== 'electric' && status !== 'paid') months[dueMonth].postedOpenBalance += amount
    }
    if (category === 'lotRent' && dueYear === projectionYear - 1 && dueMonth !== null && invoice.due_date) {
      previousYearRent.amount += amount
      if (!previousYearRent.firstDue || invoice.due_date < previousYearRent.firstDue) previousYearRent.firstDue = invoice.due_date
      if (!previousYearRent.lastDue || invoice.due_date > previousYearRent.lastDue) previousYearRent.lastDue = invoice.due_date
    }

    if (status === 'processing') processingIncome += amount
    if (status === 'paid') {
      paymentsLearned += 1
      learningByCategory[category].paidAmount += amount
      learningByCategory[category].paidCount += 1
      const cashDate = invoice.paid_at || invoice.due_date || invoice.created_at
      const month = recordMonth(cashDate)
      const year = Number(String(cashDate || '').slice(0, 4))
      if (year === projectionYear && month !== null) {
        if (category === 'association') months[month].actualAssociation += amount
        else if (category === 'lotRent') months[month].actualLotRent += amount
        else months[month].actualElectric += amount
      }
      continue
    }

    const dueDate = safeDate(invoice.due_date || invoice.created_at)
    if (status !== 'processing' && dueDate && dueDate <= matureBefore) {
      learningByCategory[category].matureUnpaidAmount += amount
      learningByCategory[category].matureUnpaidCount += 1
    }
  }

  function learnedCollectionRate(category: keyof typeof learningByCategory) {
    const data = learningByCategory[category]
    const observations = data.paidCount + data.matureUnpaidCount
    if (observations < 5 || data.matureUnpaidAmount <= 0) return 1
    const averageInvoice = (data.paidAmount + data.matureUnpaidAmount) / observations
    const priorSuccessfulAmount = averageInvoice * 5
    return Math.max(.75, Math.min(1, (data.paidAmount + priorSuccessfulAmount) / (data.paidAmount + data.matureUnpaidAmount + priorSuccessfulAmount)))
  }

  const collectionRates = {
    lotRent: learnedCollectionRate('lotRent'),
    association: learnedCollectionRate('association'),
    electric: learnedCollectionRate('electric'),
  }

  const monthlySeasonalAverages = projectionMonths.map((_, monthIndex) => {
    const siteAverages = sites
      .map((site) => weightedAverage(readingValues.get(`${site.lotNumber}:${monthIndex}`) || []))
      .filter((value) => value > 0)
    return average(siteAverages)
  })
  const campgroundFallback = average(
    sites.map((site) => weightedAverage(allSiteValues.get(site.lotNumber) || [])).filter((value) => value > 0),
  )

  let exactElectricSiteMonths = 0
  let rentHistoryMatches = 0
  let associationHistoryMatches = 0
  let configuredRentSites = 0
  let savedRentSites = 0
  let inferredRentSites = 0
  let contractDateMatches = 0
  const rentSchedulesToReview: string[] = []
  const rentForecastDetails: { lotNumber: string; installments: RentEstimate[]; review: string | null }[] = []
  const continuingRentReview: { lotNumber: string; review: string }[] = []
  const usePostedRent = lotRentTiming === 'scheduled' || lotRentTiming === 'contract'
  const usePostedAssociation = (usePostedRent || lotRentTiming === 'continuing') && postedAssociationInvoices > 0
  if (usePostedRent) {
    for (const month of months) {
      month.lotRent = month.postedLotRent
      if (usePostedAssociation) month.association = month.postedAssociation
    }
  }
  if (lotRentTiming === 'continuing' && usePostedAssociation) {
    for (const month of months) month.association = month.postedAssociation
  }

  const renewalByCamper = new Map<string, ProjectionRenewal>()
  const renewalByLot = new Map<string, ProjectionRenewal>()
  for (const renewal of renewals) {
    if (!renewal.contract_end_date && !renewal.signed_document?.signed_at && continuesUntil(renewal) === null) continue
    if (renewal.camper_id) renewalByCamper.set(String(renewal.camper_id), renewal)
    const renewalLot = normalizeLot(renewal.lot_number)
    if (renewalLot) renewalByLot.set(renewalLot, renewal)
  }

  for (const site of sites) {
    const camperIds = new Set(site.camperIds.map(String))
    const contractRenewal = site.camperIds
      .map((camperId) => renewalByCamper.get(String(camperId)))
      .find(Boolean) || renewalByLot.get(normalizeLot(site.lotNumber))
    const ownRenewal = contractRenewal && normalizeLot(contractRenewal.lot_number) === normalizeLot(site.lotNumber) &&
      camperIds.has(String(contractRenewal.camper_id || '')) ? contractRenewal : undefined
    if (lotRentTiming === 'continuing' && !site.lotRentExempt) {
      const detail = continuingRentPlan(site, rentInvoicesBySite.get(site.lotNumber) || [], ownRenewal, projectionYear)
      if (detail.review) continuingRentReview.push({ lotNumber: site.lotNumber, review: detail.review })
      for (const { dueDate, amount } of detail.installments) {
        const month = months[Number(dueDate.slice(5, 7)) - 1]
        month.continuingLotRent += amount
        month.lotRent += amount
        if (detail.assumedTiming) month.assumedTimingLotRent += amount
      }
    }
    if (lotRentTiming === 'contract' && !site.lotRentExempt) {
      const detail = estimateUnpostedRent(site, rentInvoicesBySite.get(site.lotNumber) || [], ownRenewal, projectionYear)
      if (detail.review) rentSchedulesToReview.push(site.lotNumber)
      rentForecastDetails.push({ lotNumber: site.lotNumber, ...detail })
      for (const { dueDate, amount } of detail.installments) {
        const month = Number(dueDate.slice(5, 7)) - 1
        months[month].lotRent += amount
        months[month].estimatedLotRent += amount
      }
    }
    const contractMonth = contractRenewal
      ? recordMonth(contractRenewal.contract_end_date)
      : null
    if (contractMonth !== null) contractDateMatches += 1
    const historicRentInvoice = latestBillingInvoice(
      invoices,
      camperIds,
      (type) => type.includes('rent') && !type.includes('association'),
    )
    const historicRentAmount = Number(historicRentInvoice?.total_due || 0)
    const projectedAnnualRent = site.lotRentExempt ? 0 : site.annualLotRent > 0 ? site.annualLotRent : historicRentAmount
    if (projectedAnnualRent > 0) {
      configuredRentSites += 1
      if (site.annualLotRent > 0) savedRentSites += 1
      else inferredRentSites += 1
      const historicRentMonth = historicRentInvoice
        ? recordMonth(historicRentInvoice.due_date || historicRentInvoice.created_at)
        : null
      if (historicRentMonth !== null) rentHistoryMatches += 1
      if (lotRentTiming === 'history' && historicRentMonth !== null) {
        months[historicRentMonth].lotRent += projectedAnnualRent
      } else if (!usePostedRent && lotRentTiming !== 'continuing') {
        const monthlyRent = projectedAnnualRent / 12
        for (const month of months) month.lotRent += monthlyRent
      }
    }

    const historicAssociationInvoice = latestBillingInvoice(
      invoices,
      camperIds,
      (type) => type.includes('association'),
    )
    const historicAssociationMonth = historicAssociationInvoice
      ? recordMonth(historicAssociationInvoice.due_date || historicAssociationInvoice.created_at)
      : null
    if (historicAssociationMonth !== null) associationHistoryMatches += 1
    // The association fee is one campground-wide annual charge. Contract
    // anniversaries control quarterly rent, but never move or spread this fee.
    if (!usePostedAssociation) months[fallbackAssociationMonth].association += associationFee

    for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
      const exactValues = readingValues.get(`${site.lotNumber}:${monthIndex}`) || []
      if (exactValues.length) exactElectricSiteMonths += 1
      const siteOverall = weightedAverage(allSiteValues.get(site.lotNumber) || [])
      const projectedElectric = exactValues.length
        ? weightedAverage(exactValues)
        : monthlySeasonalAverages[monthIndex] || siteOverall || campgroundFallback
      months[monthIndex].electric += projectedElectric
    }
  }

  for (const month of months) {
    month.postedLotRent = Number(month.postedLotRent.toFixed(2))
    month.estimatedLotRent = Number(month.estimatedLotRent.toFixed(2))
    month.continuingLotRent = Number(month.continuingLotRent.toFixed(2))
    month.assumedTimingLotRent = Number(month.assumedTimingLotRent.toFixed(2))
    month.postedAssociation = Number(month.postedAssociation.toFixed(2))
    month.postedOpenBalance = Number(month.postedOpenBalance.toFixed(2))
    month.grossLotRent = Number(month.lotRent.toFixed(2))
    month.grossAssociation = Number(month.association.toFixed(2))
    month.grossElectric = Number(month.electric.toFixed(2))
    month.grossTotal = Number((month.grossLotRent + month.grossAssociation + month.grossElectric).toFixed(2))
    month.lotRent = Number((month.grossLotRent * collectionRates.lotRent).toFixed(2))
    month.association = Number((month.grossAssociation * collectionRates.association).toFixed(2))
    month.electric = Number((month.grossElectric * collectionRates.electric).toFixed(2))
    month.total = Number((month.lotRent + month.association + month.electric).toFixed(2))
    month.actualLotRent = Number(month.actualLotRent.toFixed(2))
    month.actualAssociation = Number(month.actualAssociation.toFixed(2))
    month.actualElectric = Number(month.actualElectric.toFixed(2))
    month.actualTotal = Number((month.actualLotRent + month.actualAssociation + month.actualElectric).toFixed(2))
    month.variance = Number((month.actualTotal - month.total).toFixed(2))
  }

  const annualLotRent = months.reduce((sum, month) => sum + month.lotRent, 0)
  const annualAssociation = months.reduce((sum, month) => sum + month.association, 0)
  const annualElectric = months.reduce((sum, month) => sum + month.electric, 0)
  const actualLotRent = months.reduce((sum, month) => sum + month.actualLotRent, 0)
  const actualAssociation = months.reduce((sum, month) => sum + month.actualAssociation, 0)
  const actualElectric = months.reduce((sum, month) => sum + month.actualElectric, 0)
  const annualGrossPotential = months.reduce((sum, month) => sum + month.grossTotal, 0)
  const annualPostedRent = months.reduce((sum, month) => sum + month.postedLotRent, 0)
  const annualPostedAssociation = months.reduce((sum, month) => sum + month.postedAssociation, 0)
  const annualPostedOpenBalance = months.reduce((sum, month) => sum + month.postedOpenBalance, 0)
  const billableSites = sites.filter((site) => !site.lotRentExempt)
  const savedAnnualRent = billableSites.reduce((sum, site) =>
    sum + (Number.isFinite(site.annualLotRent) && site.annualLotRent > 0 ? site.annualLotRent : 0), 0)
  const sitesMissingSavedRent = billableSites
    .filter((site) => !Number.isFinite(site.annualLotRent) || site.annualLotRent <= 0)
    .map((site) => site.lotNumber)
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))

  return {
    months,
    annualLotRent,
    annualAssociation,
    annualElectric,
    annualTotal: annualLotRent + annualAssociation + annualElectric,
    actualLotRent,
    actualAssociation,
    actualElectric,
    actualTotal: actualLotRent + actualAssociation + actualElectric,
    annualGrossPotential,
    annualPostedRent,
    annualEstimatedRent: months.reduce((sum, month) => sum + month.estimatedLotRent, 0),
    annualContinuingRent: months.reduce((sum, month) => sum + month.continuingLotRent, 0),
    annualAssumedTimingRent: months.reduce((sum, month) => sum + month.assumedTimingLotRent, 0),
    continuingRentReview,
    rentSchedulesToReview: rentSchedulesToReview.sort((left, right) => left.localeCompare(right, undefined, { numeric: true })),
    rentForecastDetails,
    annualPostedAssociation,
    annualPostedOpenBalance,
    previousYearRent,
    savedAnnualRent,
    sitesWithSavedRent: billableSites.length - sitesMissingSavedRent.length,
    sitesMissingSavedRent,
    rentExemptSites: sites.length - billableSites.length,
    usePostedAssociation,
    collectionRates,
    paymentsLearned,
    paymentObservations: Object.values(learningByCategory).reduce((sum, item) => sum + item.paidCount + item.matureUnpaidCount, 0),
    processingIncome,
    electricReadingsLearned,
    electricKwhLearned,
    configuredRentSites,
    savedRentSites,
    inferredRentSites,
    missingRentSites: Math.max(0, sites.filter((site) => !site.lotRentExempt).length - configuredRentSites),
    contractDateMatches,
    scheduledRentInvoices,
    scheduledRentSites: scheduledRentSiteIds.size,
    rentHistoryMatches,
    associationHistoryMatches,
    exactElectricSiteMonths,
    totalElectricSiteMonths: sites.length * 12,
    readingYears: readingYears.size,
    latestElectricYear,
  }
}
