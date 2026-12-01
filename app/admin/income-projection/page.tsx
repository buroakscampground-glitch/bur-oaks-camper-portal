'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  Activity,
  AlertTriangle,
  BarChart3,
  BrainCircuit,
  CalendarRange,
  CircleDollarSign,
  Download,
  Gauge,
  Landmark,
  PieChart,
  Printer,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react'
import { supabase } from '../../../lib/supabase'
import { isOperationalCamper } from '../../../lib/camper-records'
import { hasAccountPolicy, type AccountPolicy } from '../../../lib/account-policies'
import { buildIncomeProjection, projectionMonths, type ProjectionSite } from '../../../lib/income-projection'
import { normalizeRentPaymentPlan } from '../../../lib/renewal-rent-schedule'

const categoryColors = {
  lotRent: '#315f3d',
  association: '#b8872e',
  electric: '#337ca0',
}

const lotKey = (value: unknown) => String(value || '').trim().toUpperCase()

function formatMoney(value: unknown, compact = false) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: compact ? 0 : 2,
  })
}

function csvCell(value: unknown) {
  return `"${String(value ?? '').replaceAll('"', '""')}"`
}

function formatDueDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
}

async function readProjectionPages<T>(
  readPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const rows: T[] = []
  const pageSize = 500
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await readPage(offset, offset + pageSize - 1)
    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < pageSize) return { data: rows, error: null }
  }
}

export default function AdminIncomeProjectionPage() {
  const [sites, setSites] = useState<ProjectionSite[]>([])
  const [readings, setReadings] = useState<any[]>([])
  const [invoices, setInvoices] = useState<any[]>([])
  const [renewals, setRenewals] = useState<any[]>([])
  const [projectionYear, setProjectionYear] = useState(new Date().getFullYear())
  const [associationFee, setAssociationFee] = useState(250)
  const [rentTimingOverride, setLotRentTiming] = useState<'scheduled' | 'continuing' | 'contract' | 'spread' | 'history' | null>(null)
  const [associationMonth, setAssociationMonth] = useState(1)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [message, setMessage] = useState('')
  const [loadError, setLoadError] = useState('')

  const loadProjectionData = useCallback(async (initialLoad = false) => {
    if (initialLoad) setLoading(true)
    else setRefreshing(true)
    if (initialLoad) setLoadError('')
    try {
      const [camperResult, lotResult, readingResult, invoiceResult, renewalResult, policyResult] = await Promise.all([
        supabase.from('campers').select('id,lot_number,role,active,rent_payment_plan,camper_since_date').eq('active', true),
        supabase.from('lots').select('lot_number,lot_rent_amount'),
        readProjectionPages((from, to) => supabase.from('electric_readings').select('camper_id,reading_date,kwh_used,amount_due').order('id').range(from, to)),
        readProjectionPages((from, to) => supabase.from('invoices').select('camper_id,invoice_type,due_date,created_at,total_due,subtotal,late_fee,status,paid_at').order('id').range(from, to)),
        supabase.from('season_renewals').select('camper_id,lot_number,contract_start_date,contract_end_date,rent_payment_plan,annual_rent,status,signed_document:documents!season_renewals_renewal_document_id_fkey(signed_at,signature_status)'),
        supabase.from('camper_account_policies').select('*').eq('active', true),
      ])

      const errors = [camperResult.error, lotResult.error, readingResult.error, invoiceResult.error, renewalResult.error, policyResult.error].filter(Boolean)
      if (errors.length) {
        const reason = errors.map((error) => error?.message).join(' ')
        if (initialLoad) setLoadError(reason || 'The income projection could not be loaded completely.')
        else setMessage('The forecast could not refresh. The last healthy projection is still shown.')
        return
      }

      const activeCampers = (camperResult.data || []).filter(isOperationalCamper)
      const rentByLot = new Map(
        (lotResult.data || []).map((lot) => [lotKey(lot.lot_number), Number(lot.lot_rent_amount || 0)]),
      )
      const siteMap = new Map<string, ProjectionSite>()
      for (const camper of activeCampers) {
        const key = lotKey(camper.lot_number)
        if (!key || key === 'STAFF') continue
        const plan = normalizeRentPaymentPlan(camper.rent_payment_plan)
        const current: ProjectionSite = siteMap.get(key) || {
          lotNumber: String(camper.lot_number || key),
          camperIds: [],
          annualLotRent: rentByLot.get(key) || 0,
          lotRentExempt: false,
          rentPaymentPlan: plan,
          camperSinceDate: camper.camper_since_date,
        }
        if (current.rentPaymentPlan !== plan) current.rentPaymentPlan = null
        if (current.camperSinceDate !== camper.camper_since_date) current.camperSinceDate = null
        current.camperIds.push(String(camper.id))
        const policies = (policyResult.data || []) as AccountPolicy[]
        current.lotRentExempt = current.lotRentExempt ||
          hasAccountPolicy(policies, 'lot_rent_exempt', camper) ||
          hasAccountPolicy(policies, 'billing_disabled', camper)
        siteMap.set(key, current)
      }

      setSites([...siteMap.values()])
      setReadings(readingResult.data || [])
      setInvoices(invoiceResult.data || [])
      setRenewals(renewalResult.data || [])
      setLastUpdated(new Date())
    } catch (error) {
      if (initialLoad) setLoadError(error instanceof Error ? error.message : 'The income projection could not be loaded completely.')
      else setMessage('The forecast could not refresh. The last healthy projection is still shown.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    const requestedYear = Number(new URLSearchParams(window.location.search).get('year'))
    if (Number.isInteger(requestedYear) && requestedYear >= 2026 && requestedYear <= 2100) {
      setProjectionYear(requestedYear)
    }
    loadProjectionData(true)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadProjectionData()
    }, 5 * 60_000)
    const refresh = () => loadProjectionData()
    let refreshDelay: number | undefined
    const refreshFromLiveChange = () => {
      window.clearTimeout(refreshDelay)
      refreshDelay = window.setTimeout(() => loadProjectionData(), 250)
    }
    const liveChanges = supabase
      .channel('income-projection-learning-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, refreshFromLiveChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'electric_readings' }, refreshFromLiveChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lots' }, refreshFromLiveChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'campers' }, refreshFromLiveChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'season_renewals' }, refreshFromLiveChange)
      .subscribe()
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(refreshDelay)
      void supabase.removeChannel(liveChanges)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [loadProjectionData])

  const currentYear = new Date().getFullYear()
  const lotRentTiming = rentTimingOverride ?? (projectionYear > currentYear ? 'continuing' : 'scheduled')
  const projection = useMemo(() => buildIncomeProjection({
    sites,
    readings,
    invoices,
    renewals,
    associationFee: Math.max(0, Number(associationFee || 0)),
    lotRentTiming,
    fallbackAssociationMonth: associationMonth,
    projectionYear,
  }), [associationFee, associationMonth, invoices, lotRentTiming, projectionYear, readings, renewals, sites])

  const strongestMonth = projection.months.reduce((best, month) => month.total > best.total ? month : best, projection.months[0])
  const slimmestMonth = projection.months.reduce((best, month) => month.total < best.total ? month : best, projection.months[0])
  const maxMonthTotal = Math.max(...projection.months.flatMap((month) => [month.total, month.actualTotal]), 1)
  const categoryRows = [
    { key: 'lotRent', label: 'Lot rent', total: projection.annualLotRent, actual: projection.actualLotRent, color: categoryColors.lotRent },
    { key: 'association', label: 'Association fees', total: projection.annualAssociation, actual: projection.actualAssociation, color: categoryColors.association },
    { key: 'electric', label: 'Estimated electric', total: projection.annualElectric, actual: projection.actualElectric, color: categoryColors.electric },
  ]
  let pieOffset = 0
  const pieSegments = categoryRows.map((category) => {
    const share = projection.annualTotal ? category.total / projection.annualTotal : 0
    const result = { ...category, share, offset: pieOffset }
    pieOffset += share * 100
    return result
  })
  const electricCoverage = projection.totalElectricSiteMonths
    ? Math.round((projection.exactElectricSiteMonths / projection.totalElectricSiteMonths) * 100)
    : 0
  const learningHealth = message
    ? 'Refresh issue'
    : projection.paymentsLearned >= 10 && projection.electricReadingsLearned >= 24
      ? 'Healthy & learning'
      : 'Learning started'

  function exportProjection() {
    const rows = [
      ['Bur Oaks projected income', projectionYear],
      ['Month', 'Expected Lot Rent', 'Expected Association', 'Expected Electric', 'Expected Collected Total', 'Gross Income Potential', 'Cash Collected Rent', 'Cash Collected Association', 'Cash Collected Electric', 'Cash Collected Total', 'Variance', 'Posted Lot Rent by Due Date', 'Estimated Unposted Lot Rent', 'Posted Association by Due Date', 'Open Rent and Association Balance', 'Continuing Rent Budget', 'Rent with Assumed Timing'],
      ...projection.months.map((month) => [month.label, month.lotRent, month.association, month.electric, month.total, month.grossTotal, month.actualLotRent, month.actualAssociation, month.actualElectric, month.actualTotal, month.variance, month.postedLotRent, month.estimatedLotRent, month.postedAssociation, month.postedOpenBalance, month.continuingLotRent, month.assumedTimingLotRent]),
      ['YEAR TOTAL', projection.annualLotRent, projection.annualAssociation, projection.annualElectric, projection.annualTotal, projection.annualGrossPotential, projection.actualLotRent, projection.actualAssociation, projection.actualElectric, projection.actualTotal, projection.actualTotal - projection.annualTotal, projection.annualPostedRent, projection.annualEstimatedRent, projection.annualPostedAssociation, projection.annualPostedOpenBalance, projection.annualContinuingRent, projection.annualAssumedTimingRent],
      [],
      ['Current occupied sites', sites.length],
      ['Occupied sites with a saved annual rate', projection.sitesWithSavedRent],
      ['Annual rent at saved rates', projection.savedAnnualRent],
      ['Sites missing an annual rate', projection.sitesMissingSavedRent.join(', ')],
      ['Rent schedules to review', projection.rentSchedulesToReview.join(', ')],
      ['Rent-exempt sites', projection.rentExemptSites],
    ]
    const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `Bur-Oaks-Income-Projection-${projectionYear}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  if (loading) {
    return <main className="income-projection-page"><div className="income-projection-loading"><BarChart3 size={34} /><p>Building the campground forecast…</p></div></main>
  }

  if (loadError) {
    return <main className="portal-loading" role="alert"><AlertTriangle aria-hidden="true" /><h1>Income projection is temporarily unavailable</h1><p>{loadError} Forecast totals, printing, and downloads are hidden until every required source is available.</p><button type="button" className="portal-loading-retry" onClick={() => loadProjectionData(true)}>Try again</button></main>
  }

  return (
    <main className="income-projection-page">
      <div className="income-projection-shell">
        <a className="income-projection-back" href="/admin"><ArrowLeft size={16} /> Back to admin</a>

        <header className="income-projection-hero">
          <div>
            <span><CalendarRange size={16} /> INCOME PLANNING</span>
            <h1>{projectionYear} income projection</h1>
            <p>See posted due dates, expected income, and cash collected by month.</p>
            <nav aria-label="Projection years" className="income-projection-year-links">
              {[currentYear, currentYear + 1].map((year) => (
                <a href={`/admin/income-projection?year=${year}`} aria-current={projectionYear === year ? 'page' : undefined} key={year}>{year}</a>
              ))}
            </nav>
          </div>
          <div className="income-projection-actions">
            <button type="button" onClick={() => window.print()}><Printer size={16} /> Print</button>
            <button type="button" onClick={exportProjection}><Download size={16} /> Download</button>
          </div>
        </header>

        {message && <p className="income-projection-message">{message}</p>}

        <section className="income-projection-panel income-projection-confidence" aria-labelledby="income-occupancy-rent">
          <header><div><h2 id="income-occupancy-rent">Occupancy and annual rent</h2></div></header>
          <div>
            <article><Landmark size={20} /><span><strong>{sites.length} occupied sites</strong>
              <small>{projection.sitesWithSavedRent} saved annual rates · {projection.rentExemptSites} rent-exempt · {projection.sitesMissingSavedRent.length} rates to verify</small>
            </span></article>
            <article><CircleDollarSign size={20} /><span><strong>{formatMoney(projection.savedAnnualRent)} annual rent at saved rates</strong>
              <small>Current rates for {projection.sitesWithSavedRent} occupied sites</small>
            </span></article>
            <article><CalendarRange size={20} /><span><strong>{formatMoney(projection.annualPostedRent)} in {projectionYear} rent invoices</strong>
              <small>{projection.scheduledRentSites} of {sites.length} occupied sites have posted rent for {projectionYear}</small>
            </span></article>
          </div>
          {projection.annualPostedAssociation > 0 && (
            <p>Current annual rent at saved rates plus {projectionYear} posted association fees comes to <strong>{formatMoney(projection.savedAnnualRent + projection.annualPostedAssociation)}</strong> before electricity.</p>
          )}
          {projection.sitesMissingSavedRent.length > 0 && <p>Annual rates to verify for lots {projection.sitesMissingSavedRent.join(', ')}.</p>}
          {projection.previousYearRent.firstDue && (
            <p>The portal has <strong>{formatMoney(projection.previousYearRent.amount)} in {projectionYear - 1} rent invoices</strong> for the current occupied sites, with due dates from {formatDueDate(projection.previousYearRent.firstDue)} through {formatDueDate(projection.previousYearRent.lastDue)}.</p>
          )}
        </section>

        <section className="income-projection-controls" aria-label="Projection assumptions">
          <div>
            <small>PLANNING ASSUMPTIONS</small>
            <h2>Adjust the forecast</h2>
            <p>Updates when payments or meter readings change{lastUpdated ? ` · Updated ${lastUpdated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}{refreshing ? ' · Refreshing…' : ''}</p>
          </div>
          <label><span>Projection year</span><input type="number" min="2026" max="2100" value={projectionYear} onChange={(event) => setProjectionYear(Number(event.target.value || new Date().getFullYear()))} /></label>
          {projection.usePostedAssociation
            ? <label><span>Posted association fees</span><input disabled value={formatMoney(projection.annualPostedAssociation)} /></label>
            : <label><span>Association fee per site</span><div><i>$</i><input type="number" min="0" step="1" value={associationFee} onChange={(event) => setAssociationFee(Number(event.target.value || 0))} /></div></label>}
          <label><span>Lot-rent projection</span><select value={lotRentTiming} onChange={(event) => setLotRentTiming(event.target.value as typeof lotRentTiming)}><option value="continuing">Continuing rent plan</option><option value="scheduled">Actual invoice due dates</option><option value="contract">History-supported installments</option><option value="spread">Planning estimate · spread evenly</option><option value="history">Planning estimate · prior invoice month</option></select></label>
          {projection.usePostedAssociation
            ? <label><span>Association timing</span><input disabled value="Invoice due dates" /></label>
            : <label><span>Planning association fee month</span><select value={associationMonth} onChange={(event) => setAssociationMonth(Number(event.target.value))}>{projectionMonths.map((month, index) => <option value={index} key={month}>{month}</option>)}</select></label>}
        </section>

        {lotRentTiming === 'continuing' && (
          <section className="income-projection-panel income-projection-table-card" aria-labelledby="continuing-rent-plan">
            <header><div><h2 id="continuing-rent-plan">{projectionYear} continuing rent plan</h2></div></header>
            <div className="income-projection-table-wrap income-projection-due-table">
              <table>
                <thead><tr><th scope="col">Month</th><th scope="col">Budgeted rent</th><th scope="col">Of that, timing assumed</th><th scope="col">Posted rent</th></tr></thead>
                <tbody>{projection.months.map((month) => (
                  <tr key={month.label}><td><strong>{month.label}</strong></td><td><strong>{formatMoney(month.continuingLotRent)}</strong></td><td>{formatMoney(month.assumedTimingLotRent)}</td><td>{formatMoney(month.postedLotRent)}</td></tr>
                ))}</tbody>
                <tfoot><tr><td>YEAR TOTAL</td><td>{formatMoney(projection.annualContinuingRent)}</td><td>{formatMoney(projection.annualAssumedTimingRent)}</td><td>{formatMoney(projection.annualPostedRent)}</td></tr></tfoot>
              </table>
            </div>
            <p className="income-projection-note">The budget carries saved payment plans through routine renewals. A recorded departure or lease cancellation ends the forecast for that camper. Posted rent tracks actual invoices.</p>
            {projection.continuingRentReview.length > 0 && (
              <details className="income-projection-rent-review">
                <summary>{projection.continuingRentReview.length} sites with rate or timing assumptions</summary>
                <ul>{[...projection.continuingRentReview].sort((a, b) => a.lotNumber.localeCompare(b.lotNumber, undefined, { numeric: true }))
                  .map((site) => <li key={site.lotNumber}><strong>Lot {site.lotNumber}</strong> · {site.review}</li>)}</ul>
              </details>
            )}
          </section>
        )}

        {lotRentTiming === 'contract' && (
          <section className="income-projection-panel income-projection-table-card" aria-labelledby="rent-schedule-forecast">
            <header><div><h2 id="rent-schedule-forecast">{projectionYear} lot rent by payment schedule</h2></div></header>
            <div className="income-projection-table-wrap income-projection-due-table">
              <table>
                <thead><tr><th scope="col">Month</th><th scope="col">Identified rent</th><th scope="col">Estimated unposted rent</th><th scope="col">Posted rent</th></tr></thead>
                <tbody>{projection.months.map((month) => (
                  <tr key={month.label}><td><strong>{month.label}</strong></td><td><strong>{formatMoney(month.postedLotRent + month.estimatedLotRent)}</strong></td><td>{formatMoney(month.estimatedLotRent)}</td><td>{formatMoney(month.postedLotRent)}</td></tr>
                ))}</tbody>
                <tfoot><tr><td>YEAR TOTAL</td><td>{formatMoney(projection.annualPostedRent + projection.annualEstimatedRent)}</td><td>{formatMoney(projection.annualEstimatedRent)}</td><td>{formatMoney(projection.annualPostedRent)}</td></tr></tfoot>
              </table>
            </div>
            <p className="income-projection-note">Identified rent includes posted invoices and estimates supported by recorded due dates. Lots with unresolved rates or dates can add to the estimate.</p>
            {projection.rentSchedulesToReview.length > 0 && (
              <details className="income-projection-rent-review">
                <summary>{projection.rentSchedulesToReview.length} schedules to review</summary>
                <ul>{[...projection.rentForecastDetails].filter((site) => site.review)
                  .sort((a, b) => a.lotNumber.localeCompare(b.lotNumber, undefined, { numeric: true }))
                  .map((site) => <li key={site.lotNumber}><strong>Lot {site.lotNumber}</strong> · {site.review}</li>)}</ul>
              </details>
            )}
          </section>
        )}

        <section className="income-projection-panel income-projection-table-card" aria-labelledby="posted-due-dates">
          <header><div><h2 id="posted-due-dates">Rent and association by due date</h2></div><span>Posted invoices for {projectionYear}</span></header>
          <div className="income-projection-table-wrap income-projection-due-table">
            <table>
              <thead><tr><th scope="col">Month</th><th scope="col">Lot rent</th><th scope="col">Association</th><th scope="col">Posted total</th><th scope="col">Open balance</th></tr></thead>
              <tbody>
                {projection.months.map((month) => (
                  <tr key={month.label}>
                    <td><strong>{month.label}</strong></td>
                    <td>{formatMoney(month.postedLotRent)}</td>
                    <td>{formatMoney(month.postedAssociation)}</td>
                    <td><strong>{formatMoney(month.postedLotRent + month.postedAssociation)}</strong></td>
                    <td>{formatMoney(month.postedOpenBalance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr>
                <td>YEAR TOTAL</td><td>{formatMoney(projection.annualPostedRent)}</td>
                <td>{formatMoney(projection.annualPostedAssociation)}</td>
                <td>{formatMoney(projection.annualPostedRent + projection.annualPostedAssociation)}</td>
                <td>{formatMoney(projection.annualPostedOpenBalance)}</td>
              </tr></tfoot>
            </table>
          </div>
          <p className="income-projection-note">Open balance includes unpaid and processing invoices. This table tracks posted invoices. The payment schedule includes estimated unposted rent.</p>
        </section>

        <section className="income-projection-kpis">
          <article><span><BrainCircuit size={21} /></span><div><small>{projectionYear} {lotRentTiming === 'scheduled' ? 'FORECAST USING POSTED RENT' : 'PLANNING ESTIMATE'}</small><strong>{formatMoney(projection.annualTotal)}</strong><em>{formatMoney(projection.annualLotRent)} rent + {formatMoney(projection.annualAssociation)} association + {formatMoney(projection.annualElectric)} estimated electric</em></div></article>
          <article><span><CircleDollarSign size={21} /></span><div><small>{projectionYear} CASH COLLECTED</small><strong>{formatMoney(projection.actualTotal)}</strong><em>Only successfully paid invoices</em></div></article>
          <article><span><TrendingUp size={21} /></span><div><small>STRONGEST MONTH</small><strong>{strongestMonth.label}</strong><em>{formatMoney(strongestMonth.total)} projected</em></div></article>
          <article><span><TrendingDown size={21} /></span><div><small>SLIMMEST MONTH</small><strong>{slimmestMonth.label}</strong><em>{formatMoney(slimmestMonth.total)} projected</em></div></article>
        </section>

        <section className="income-projection-panel income-projection-learning">
          <header>
            <div><small>ADAPTIVE LEARNING ENGINE</small><h2>The forecast improves as Bur Oaks operates</h2></div>
            <span className={message ? 'degraded' : ''}><Activity size={15} /> {learningHealth}</span>
          </header>
          <div>
            <article><BrainCircuit size={21} /><span><strong>{projection.paymentsLearned} successful payments learned</strong><small>{projection.paymentObservations} mature payment outcomes shape expected collection; new ACH and card results update the model automatically.</small></span></article>
            <article><Zap size={21} /><span><strong>{projection.electricReadingsLearned} electric readings · {Number(projection.electricKwhLearned).toLocaleString()} kWh</strong><small>Recent seasons receive more weight, while missing site-months use Bur Oaks' learned seasonal pattern.</small></span></article>
            <article><Gauge size={21} /><span><strong>{formatMoney(projection.processingIncome)} still processing</strong><small>Pending ACH is watched, but it is not counted as cash collected until Stripe confirms payment.</small></span></article>
          </div>
        </section>

        <section className="income-projection-main-grid">
          <article className="income-projection-panel income-projection-month-chart">
            <header><div><small>FORECAST VS. CASH</small><h2>Month-by-month income flow</h2></div><span>The white line is cash collected</span></header>
            <div className="income-projection-bars" aria-label={`${projectionYear} projected income by month`}>
              {projection.months.map((month) => (
                <div key={month.label}>
                  <span>{formatMoney(month.total, true)}</span>
                  <i>
                    <b className="electric" style={{ height: `${(month.electric / maxMonthTotal) * 100}%` }} />
                    <b className="association" style={{ height: `${(month.association / maxMonthTotal) * 100}%` }} />
                    <b className="rent" style={{ height: `${(month.lotRent / maxMonthTotal) * 100}%` }} />
                    {month.actualTotal > 0 && <em style={{ bottom: `${(month.actualTotal / maxMonthTotal) * 100}%` }} title={`Cash collected: ${formatMoney(month.actualTotal)}`} />}
                  </i>
                  <small>{month.label.slice(0, 3)}</small>
                </div>
              ))}
            </div>
            <footer>
              <span><i style={{ background: categoryColors.lotRent }} /> Lot rent</span>
              <span><i style={{ background: categoryColors.association }} /> Association</span>
              <span><i style={{ background: categoryColors.electric }} /> Estimated electric</span>
              <span><i className="actual-line" /> Cash collected</span>
            </footer>
          </article>

          <article className="income-projection-panel income-projection-pie-card">
            <header><div><small>YEARLY MIX</small><h2>Where projected income comes from</h2></div><PieChart size={22} /></header>
            <div className="income-projection-donut-wrap">
              <svg viewBox="0 0 220 220" role="img" aria-label="Projected annual income pie chart">
                <circle cx="110" cy="110" r="78" fill="none" stroke="#ece8de" strokeWidth="38" />
                {pieSegments.map((segment) => (
                  <circle
                    key={segment.key}
                    cx="110"
                    cy="110"
                    r="78"
                    fill="none"
                    stroke={segment.color}
                    strokeWidth="38"
                    pathLength="100"
                    strokeDasharray={`${segment.share * 100} ${100 - segment.share * 100}`}
                    strokeDashoffset={-segment.offset}
                    transform="rotate(-90 110 110)"
                  />
                ))}
              </svg>
              <div><small>YEAR TOTAL</small><strong>{formatMoney(projection.annualTotal, true)}</strong></div>
            </div>
            <div className="income-projection-legend">
              {categoryRows.map((category) => (
                <p key={category.key}><i style={{ background: category.color }} /><span><strong>{category.label}</strong><small>{projection.annualTotal ? Math.round((category.total / projection.annualTotal) * 100) : 0}% · Cash collected {formatMoney(category.actual)}</small></span><b>{formatMoney(category.total)}</b></p>
              ))}
            </div>
          </article>
        </section>

        <section className="income-projection-panel income-projection-confidence">
          <header><div><small>FORECAST CONFIDENCE</small><h2>What the projection is based on</h2></div></header>
          <div>
            <article><Landmark size={20} /><span><strong>{projection.configuredRentSites} of {sites.length}</strong><small>{projection.savedRentSites} use saved annual rent; {projection.inferredRentSites} use the latest lot-rent invoice</small></span></article>
            <article><CalendarRange size={20} /><span><strong>{lotRentTiming === 'scheduled' ? `${projection.scheduledRentInvoices} scheduled rent invoices` : lotRentTiming === 'contract' ? `${formatMoney(projection.annualEstimatedRent)} estimated unposted rent` : lotRentTiming === 'continuing' ? `${formatMoney(projection.annualContinuingRent)} budgeted lot rent` : lotRentTiming === 'spread' ? 'Even monthly planning' : `${projection.rentHistoryMatches} prior invoice months modeled`}</strong><small>{lotRentTiming === 'scheduled' ? `${projection.scheduledRentSites} sites have rent invoices due in ${projectionYear}` : lotRentTiming === 'contract' ? 'The forecast uses posted invoices and estimates remaining installments from each site’s saved payment plan.' : lotRentTiming === 'continuing' ? 'Saved quarterly and twice-yearly plans continue while the site remains occupied.' : lotRentTiming === 'spread' ? `${projection.configuredRentSites} saved annual rent amounts are divided across all 12 months` : 'Planning estimate based on the latest saved rent invoice month'}</small></span></article>
            <article><Gauge size={20} /><span><strong>{electricCoverage}% exact seasonal coverage</strong><small>{projection.readingYears} year{projection.readingYears === 1 ? '' : 's'} of electric usage found{projection.latestElectricYear ? `; ${projection.latestElectricYear} is weighted most heavily` : ''}; missing months use the campground seasonal average</small></span></article>
          </div>
          {projection.missingRentSites > 0 && <p><strong>{projection.missingRentSites} active campsite{projection.missingRentSites === 1 ? '' : 's'} need an annual lot-rent amount.</strong> Their rent is not guessed or included until it is entered in Camper Management or Lots.</p>}
        </section>

        <section className="income-projection-panel income-projection-table-card">
          <header><div><small>12-MONTH DETAIL</small><h2>{projectionYear} projection table</h2></div></header>
          <div className="income-projection-table-wrap">
            <table>
              <thead><tr><th>Month</th><th>Learned forecast</th><th>Cash rent</th><th>Cash association</th><th>Cash electric</th><th>Cash total</th><th>Difference</th></tr></thead>
              <tbody>
                {projection.months.map((month) => {
                  const strength = month.monthIndex === strongestMonth.monthIndex ? 'Strongest' : month.monthIndex === slimmestMonth.monthIndex ? 'Slimmest' : 'Typical'
                  return <tr key={`row-${month.label}`}><td><strong>{month.label}</strong><span className={strength.toLowerCase()}>{strength}</span></td><td>{formatMoney(month.total)}</td><td>{formatMoney(month.actualLotRent)}</td><td>{formatMoney(month.actualAssociation)}</td><td>{formatMoney(month.actualElectric)}</td><td><strong>{formatMoney(month.actualTotal)}</strong></td><td className={month.variance >= 0 ? 'positive' : 'negative'}>{month.actualTotal ? formatMoney(month.variance) : '—'}</td></tr>
                })}
              </tbody>
              <tfoot><tr><td>YEAR TOTAL</td><td>{formatMoney(projection.annualTotal)}</td><td>{formatMoney(projection.actualLotRent)}</td><td>{formatMoney(projection.actualAssociation)}</td><td>{formatMoney(projection.actualElectric)}</td><td>{formatMoney(projection.actualTotal)}</td><td>{formatMoney(projection.actualTotal - projection.annualTotal)}</td></tr></tfoot>
            </table>
          </div>
        </section>

        <p className="income-projection-note">Recent electric readings carry more weight in the electric estimate. Pending ACH is counted as cash when the payment clears.</p>
      </div>
    </main>
  )
}
