'use client'

import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  CreditCard,
  FileText,
  Hourglass,
  Leaf,
  LockKeyhole,
  MessageSquareText,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  UsersRound,
  WalletCards,
} from 'lucide-react'
import { getCurrentCamper, supabase } from '../../lib/supabase'
import { checkoutItems, type ExtraPaymentDestination, type InvoicePaymentMethod } from '../../lib/stripe'
import { saveSmsConsentPreference } from '../../lib/sms-consent'
import { fallbackInvoiceLine, invoiceLineDetails } from '../../lib/invoice-display'
import {
  achProcessingFeeLabel,
  calculateAchProcessingFee,
  calculateCardProcessingFee,
  cardProcessingFeeSettings,
  loadPaymentFeeSettings,
} from '../../lib/payment-fees'
import {
  createAutoPayEnrollment,
  disableAutoPay,
  getAutoPayStatus,
  type AutoPayPaymentMethod,
  type AutoPayPreference,
} from '../../lib/autopay'
import InvoiceSmsOptInAlert from '../components/invoice-sms-opt-in-alert'
import { dueDateTimingBucket, invoiceTimingBucket, isInvoiceClosed, isInvoiceDueNow, isInvoiceOutstanding, isInvoicePaid, isInvoiceUpcoming, todayInCentral, totalInvoiceBalance, type InvoiceTimingBucket } from '../../lib/invoice-balance'
import { achExpectedLabel } from '../../lib/ach-expected-date'
import { camperInvoiceStatus } from '../../lib/camper-invoice-status'
import PaymentReviewDialog from '../components/payment-review-dialog'
import type { LotRentScheduleEntry } from '../../lib/camper-lot-rent-schedule'

type InvoiceFilter = InvoiceTimingBucket

const invoiceFilterOptions: Array<{ key: InvoiceFilter; label: string; short: string }> = [
  { key: 'late', label: 'Late', short: 'Past the due date' },
  { key: 'due-now', label: 'Due now', short: 'Due today' },
  { key: 'due-7', label: 'Due in 7 days', short: 'Next 7 days' },
  { key: 'due-8-30', label: 'Due in 8–30', short: 'Coming soon' },
  { key: 'future', label: 'Future', short: 'More than 30 days' },
  { key: 'paid', label: 'Paid', short: 'Payment history' },
]

const invoiceFilterCopy: Record<InvoiceFilter, { title: string; empty: string }> = {
  late: { title: 'Late invoices', empty: 'Nothing is late.' },
  'due-now': { title: 'Due now', empty: 'Nothing is due now.' },
  'due-7': { title: 'Due in the next 7 days', empty: 'Nothing is due in the next 7 days.' },
  'due-8-30': { title: 'Due in 8–30 days', empty: 'Nothing is due in 8–30 days.' },
  future: { title: 'Future scheduled bills', empty: 'No bills are scheduled more than 30 days out.' },
  processing: { title: 'Payments processing', empty: 'No payments are processing.' },
  paid: { title: 'Paid history', empty: 'No paid invoices yet.' },
}

function formatMoney(value: unknown) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  })
}

function formatDate(value?: string) {
  if (!value) return 'No due date'

  const date = new Date(`${value}T12:00:00`)
  if (Number.isNaN(date.getTime())) return value

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function formatPaymentDate(value?: string) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function invoiceAdjustmentTotal(invoice: any, phrase: string) {
  return (Array.isArray(invoice?.invoice_items) ? invoice.invoice_items : []).reduce(
    (sum: number, item: any) => String(item?.description || '').toLowerCase().includes(phrase)
      ? sum + Math.abs(Number(item?.total ?? item?.amount ?? 0))
      : sum,
    0,
  )
}

function nextOpenInvoice(invoiceList: any[]) {
  return invoiceList
    .filter(isInvoiceOutstanding)
    .sort((left, right) => String(left.due_date || '9999-99-99').localeCompare(String(right.due_date || '9999-99-99')))[0]
}

function planLabel(preference?: AutoPayPreference | null) {
  if (preference === 'electric') return 'Electric bills'
  if (preference === 'rent') return 'Quarterly lot rent'
  return 'Electric and lot rent'
}

export default function InvoicesPage() {
  const [camper, setCamper] = useState<any>(null)
  const [invoices, setInvoices] = useState<any[]>([])
  const [rentSchedule, setRentSchedule] = useState<LotRentScheduleEntry[] | null>(null)
  const [selectedInvoices, setSelectedInvoices] = useState<string[]>([])
  const [filter, setFilter] = useState<InvoiceFilter>('due-now')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [checkoutLoading, setCheckoutLoading] = useState(false)
  const [checkoutMessage, setCheckoutMessage] = useState('')
  const [checkoutRecoveryUrl, setCheckoutRecoveryUrl] = useState('')
  const [processingInvoiceId, setProcessingInvoiceId] = useState('')
  const [creditBalance, setCreditBalance] = useState(0)
  const [creditDetails, setCreditDetails] = useState({ lotRent: 0, general: 0 })
  const [autoPayStatus, setAutoPayStatus] = useState<any>({ enabled: false })
  const [autoPayPreference, setAutoPayPreference] = useState<AutoPayPreference>('both')
  const [autoPayPaymentMethod, setAutoPayPaymentMethod] = useState<AutoPayPaymentMethod>('card')
  const [autoPayConsent, setAutoPayConsent] = useState(false)
  const [autoPayLoading, setAutoPayLoading] = useState(false)
  const [autoPayMessage, setAutoPayMessage] = useState('')
  const [smsOptIn, setSmsOptIn] = useState(false)
  const [smsSaving, setSmsSaving] = useState(false)
  const [smsMessage, setSmsMessage] = useState('')
  const [feeSettings, setFeeSettings] = useState(cardProcessingFeeSettings())
  const [familyBillingAccounts, setFamilyBillingAccounts] = useState<any[]>([])
  const [invoicePaymentMethod, setInvoicePaymentMethod] = useState<InvoicePaymentMethod>('card')
  const [paymentTotal, setPaymentTotal] = useState('')
  const [extraPaymentDestination, setExtraPaymentDestination] = useState<ExtraPaymentDestination>('lot_rent')
  const [pendingPayment, setPendingPayment] = useState<{ invoices: any[]; requestedTotal: number } | null>(null)
  const checkoutRef = useRef(false)

  useEffect(() => {
    const view = new URLSearchParams(window.location.search).get('view')
    const requestedFilter = invoiceFilterOptions.find((option) => option.key === view)
    if (requestedFilter) setFilter(requestedFilter.key)
  }, [])

  useEffect(() => {
    if (loading || window.location.hash !== '#invoices-due-now') return
    document.getElementById('invoices-due-now')?.scrollIntoView()
  }, [loading])

  useEffect(() => {
    async function loadAccount() {
      setLoading(true)
      setLoadError('')
      try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser()

      if (authError) throw authError

      if (!user?.email) {
        window.location.href = '/login'
        return
      }

      const camperData = await getCurrentCamper()

      if (!camperData) {
        throw new Error('Your camper account could not be found.')
      }

      setCamper(camperData)
      setSmsOptIn(Boolean(camperData.sms_opt_in))

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      const token = sessionData.session?.access_token
      if (!token) throw new Error('Your secure billing session could not be confirmed.')

      const [invoiceAccount, paymentFeeSettings, familyBillingResponse] = await Promise.all([
        fetch('/api/camper-invoices', {
              headers: { Authorization: `Bearer ${token}` },
            })
              .then(async (response) => {
                const result = await response.json()
                if (!response.ok) throw new Error(result.error || 'Unable to load your invoices.')
                return result
              })
              .catch(async () => {
                const [invoiceFallback, creditFallback] = await Promise.all([
                  supabase.from('invoices').select('*, invoice_items(*)').eq('camper_id', camperData.id).order('due_date', { ascending: false }),
                  supabase.from('account_credits').select('remaining_amount,status,applies_to').eq('camper_id', camperData.id).eq('status', 'active').gt('remaining_amount', 0),
                ])
                if (invoiceFallback.error || creditFallback.error) {
                  throw invoiceFallback.error || creditFallback.error
                }
                return {
                  invoices: invoiceFallback.data || [],
                  accountCredit: (creditFallback.data || []).reduce((sum, credit) => sum + Number(credit.remaining_amount || 0), 0),
                  accountCreditDetails: {
                    lotRent: (creditFallback.data || []).filter((credit) => credit.applies_to === 'lot_rent').reduce((sum, credit) => sum + Number(credit.remaining_amount || 0), 0),
                    general: (creditFallback.data || []).filter((credit) => credit.applies_to !== 'lot_rent').reduce((sum, credit) => sum + Number(credit.remaining_amount || 0), 0),
                  },
                }
              }),
        loadPaymentFeeSettings(supabase),
        fetch('/api/authorized-billing', {
              headers: { Authorization: `Bearer ${token}` },
            }),
      ])

      setInvoices(invoiceAccount.invoices || [])
      setRentSchedule(invoiceAccount.rentSchedule ?? null)
      setFeeSettings(paymentFeeSettings)
      setCreditBalance(Number(invoiceAccount.accountCredit || 0))
      setCreditDetails({
        lotRent: Number(invoiceAccount.accountCreditDetails?.lotRent || 0),
        general: Number(invoiceAccount.accountCreditDetails?.general || 0),
      })
      const familyBilling = await familyBillingResponse.json().catch(() => ({}))
      if (!familyBillingResponse.ok) throw new Error(familyBilling.error || 'Authorized billing accounts could not be loaded.')
      setFamilyBillingAccounts(familyBilling.accounts || [])
      await refreshAutoPayStatus()

      if (new URLSearchParams(window.location.search).get('autopay') === 'success') {
        setAutoPayMessage('Your payment method was saved. AutoPay will be active shortly.')
        window.setTimeout(refreshAutoPayStatus, 1500)
      }
      } catch (error) {
        console.error('Unable to open camper billing:', error)
        setLoadError('We could not open your billing account. No payment was started. Check your connection and try again.')
      } finally {
        setLoading(false)
      }
    }

    loadAccount()
  }, [])

  useEffect(() => {
    if (!camper?.id) return

    async function refreshInvoiceStatuses() {
      const { data } = await supabase
        .from('invoices')
        .select('*, invoice_items(*)')
        .eq('camper_id', camper.id)
        .order('due_date', { ascending: false })

      if (data) setInvoices(data)

      try {
        const { data: session } = await supabase.auth.getSession()
        if (!session.session?.access_token) return
        const response = await fetch('/api/camper-invoices', {
          headers: { Authorization: `Bearer ${session.session.access_token}` },
        })
        if (response.ok) setRentSchedule((await response.json()).rentSchedule ?? null)
      } catch {
        // Keep the last verified schedule while the invoice list refreshes.
      }
    }

    const invoiceChannel = supabase
      .channel(`camper-invoice-list-live-${camper.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'invoices', filter: `camper_id=eq.${camper.id}` },
        refreshInvoiceStatuses,
      )
      .subscribe()
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshInvoiceStatuses()
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshInvoiceStatuses()
    }, 2 * 60_000)
    window.addEventListener('focus', refreshInvoiceStatuses)
    window.addEventListener('pageshow', refreshInvoiceStatuses)
    document.addEventListener('visibilitychange', refreshWhenVisible)

    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshInvoiceStatuses)
      window.removeEventListener('pageshow', refreshInvoiceStatuses)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
      void supabase.removeChannel(invoiceChannel)
    }
  }, [camper?.id])

  async function refreshAutoPayStatus() {
    try {
      const status = await getAutoPayStatus()
      setAutoPayStatus(status)
      if (status.preference) setAutoPayPreference(status.preference)
      if (status.paymentMethod === 'ach' || status.paymentMethod === 'card') {
        setAutoPayPaymentMethod(status.paymentMethod)
      }
    } catch (error: any) {
      setAutoPayMessage(error.message)
    }
  }

  async function enrollInAutoPay() {
    if (!autoPayConsent) {
      setAutoPayMessage('Please authorize recurring charges before continuing.')
      return
    }

    setAutoPayLoading(true)
    setAutoPayMessage('')

    try {
      const result = await createAutoPayEnrollment(autoPayPreference, autoPayPaymentMethod)
      if (!result.url) throw new Error('Stripe enrollment link is unavailable.')
      window.location.href = result.url
    } catch (error: any) {
      setAutoPayMessage(error.message)
      setAutoPayLoading(false)
    }
  }

  async function turnOffAutoPay() {
    if (!window.confirm('Turn off AutoPay for future invoices?')) return

    setAutoPayLoading(true)

    try {
      await disableAutoPay()
      await refreshAutoPayStatus()
      setAutoPayMessage('AutoPay has been turned off.')
    } catch (error: any) {
      setAutoPayMessage(error.message)
    } finally {
      setAutoPayLoading(false)
    }
  }

  async function saveSmsPreference(nextValue = smsOptIn) {
    if (!camper?.id) return

    setSmsSaving(true)
    setSmsMessage('')

    try {
      const data = await saveSmsConsentPreference(Boolean(nextValue))
      setCamper(data)
      setSmsOptIn(Boolean(data.sms_opt_in))
      setSmsMessage(data.sms_opt_in ? 'Text alerts are turned on.' : 'Text alerts are turned off.')
    } catch (error: any) {
      setSmsMessage(error.message)
    }

    setSmsSaving(false)
  }

  const payableInvoices = invoices.filter((invoice) => isInvoiceOutstanding(invoice) && invoice.status !== 'processing')
  const billingSiteAccounts = [
    {
      id: camper?.id,
      lot_number: camper?.lot_number,
      first_name: camper?.first_name,
      last_name: camper?.last_name,
      invoices,
      rentSchedule,
      accountCredit: creditBalance,
      primary: true,
    },
    ...familyBillingAccounts.map((account) => ({ ...account, primary: false })),
  ].filter((account) => account.id)
  const allBillingInvoices = billingSiteAccounts.flatMap((account) =>
    (Array.isArray(account.invoices) ? account.invoices : []).map((invoice: any) => ({ ...invoice, billingLot: account.lot_number }))
  )
  const allOpenInvoices = allBillingInvoices.filter(isInvoiceOutstanding)
  const allDueNowInvoices = allOpenInvoices.filter((invoice) => isInvoiceDueNow(invoice))
  const allUpcomingInvoices = allOpenInvoices.filter((invoice) => isInvoiceUpcoming(invoice))
  const allOpenBalance = totalInvoiceBalance(allOpenInvoices)
  const allAmountDueNow = totalInvoiceBalance(allDueNowInvoices)
  const allUpcomingTotal = totalInvoiceBalance(allUpcomingInvoices)
  const allUnusedCredit = billingSiteAccounts.reduce((sum, account) => sum + Number(account.accountCredit || 0), 0)
  const allPaidInvoiceCount = allBillingInvoices.filter(isInvoicePaid).length
  const billingLotLabel = billingSiteAccounts.map((account) => account.lot_number).filter(Boolean).join(' & ')
  const rentScheduleGroups = billingSiteAccounts.filter((account) => Array.isArray(account.rentSchedule) && account.rentSchedule.length)
  const rentScheduleUnavailable = billingSiteAccounts.some((account) => account.rentSchedule === null)
  const selectedTotal = payableInvoices
    .filter((invoice) => selectedInvoices.includes(invoice.id))
    .reduce((sum, invoice) => sum + Number(invoice.total_due || 0), 0)
  const enteredPaymentTotal = Math.min(10_000, Math.max(0, Number(paymentTotal) || 0))
  const selectedInvoicePayment = selectedInvoices.length === 1
    ? Math.min(selectedTotal, enteredPaymentTotal || selectedTotal)
    : selectedTotal
  const selectedRemaining = Math.max(0, selectedTotal - selectedInvoicePayment)
  const selectedExtraAmount = selectedInvoices.length && enteredPaymentTotal > selectedTotal
    ? enteredPaymentTotal - selectedTotal
    : 0
  const selectedBelowMinimum = selectedInvoices.length > 0 && enteredPaymentTotal > 0 && enteredPaymentTotal < 0.5
  const selectedUnderpayment = selectedInvoices.length > 1 && enteredPaymentTotal > 0 && enteredPaymentTotal < selectedTotal
  const selectedPaymentSubtotal = selectedInvoicePayment + selectedExtraAmount
  const selectedProcessingFee = selectedInvoices.length
    ? invoicePaymentMethod === 'card'
      ? calculateCardProcessingFee(selectedPaymentSubtotal, feeSettings)
      : calculateAchProcessingFee(selectedPaymentSubtotal)
    : 0
  const selectedChargeTotal = selectedPaymentSubtotal + selectedProcessingFee
  const today = todayInCentral()
  const groupedInvoices = Object.fromEntries(
    [...invoiceFilterOptions.map((option) => option.key), 'processing'].map((key) => [
      key,
      invoices.filter((invoice) => invoiceTimingBucket(invoice, today) === key),
    ])
  ) as Record<InvoiceFilter, any[]>
  const processingInvoices = groupedInvoices.processing
  const visibleInvoices = groupedInvoices[filter]
  const scheduledRentByWindow = new Map<InvoiceFilter, LotRentScheduleEntry[]>()
  for (const entry of rentSchedule || []) {
    if (entry.status !== 'scheduled' || entry.dueDate < today) continue
    const bucket = dueDateTimingBucket(entry.dueDate, today)
    const entries = scheduledRentByWindow.get(bucket) || []
    entries.push(entry)
    scheduledRentByWindow.set(bucket, entries)
  }
  const visibleScheduledRent = scheduledRentByWindow.get(filter) || []
  const nextScheduledRent = scheduledRentByWindow.get('due-now')?.[0] ||
    scheduledRentByWindow.get('due-7')?.[0] ||
    scheduledRentByWindow.get('due-8-30')?.[0]
  const visiblePayableInvoices = visibleInvoices.filter((invoice) => isInvoiceOutstanding(invoice) && invoice.status !== 'processing')
  const filterCopy = invoiceFilterCopy[filter]

  function chooseFilter(nextFilter: InvoiceFilter) {
    setFilter(nextFilter)
    setSelectedInvoices([])
  }

  function toggleInvoice(id: string) {
    setSelectedInvoices((current) =>
      current.includes(id)
        ? current.filter((invoiceId) => invoiceId !== id)
        : [...current, id]
    )
  }

  function buildCheckoutItems(invoiceList: any[]) {
    return invoiceList.map((invoice) => ({
      name: `Invoice ${invoice.invoice_number}`,
      amount: Math.round(Number(invoice.total_due || 0) * 100),
      currency: 'usd',
      quantity: 1,
    }))
  }

  function reviewPayment(invoicesToPay: any[], requestedTotal?: number) {
    if (checkoutRef.current) return

    const invoiceTotal = invoicesToPay.reduce((sum, invoice) => sum + Number(invoice.total_due || 0), 0)
    const amountToReview = requestedTotal ?? (enteredPaymentTotal || invoiceTotal)
    if (amountToReview < 0.5) {
      setCheckoutMessage('Enter at least $0.50 for an online payment.')
      return
    }
    if (amountToReview < invoiceTotal && invoicesToPay.length !== 1) {
      setCheckoutMessage('To pay part of a bill, choose one invoice at a time.')
      return
    }
    setCheckoutMessage('')
    setCheckoutRecoveryUrl('')
    setPendingPayment({ invoices: invoicesToPay, requestedTotal: amountToReview })
  }

  async function startReviewedPayment() {
    if (checkoutRef.current || !pendingPayment) return
    const invoicesToPay = pendingPayment.invoices
    const invoiceTotal = invoicesToPay.reduce((sum, invoice) => sum + Number(invoice.total_due || 0), 0)
    const invoicePaymentAmount = Math.min(invoiceTotal, pendingPayment.requestedTotal)
    const extraAmount = Math.max(0, pendingPayment.requestedTotal - invoiceTotal)
    checkoutRef.current = true
    setCheckoutLoading(true)
    setCheckoutMessage('Opening secure Stripe checkout…')

    try {
      const session = await checkoutItems(
        buildCheckoutItems(invoicesToPay),
        `${window.location.origin}/success`,
        `${window.location.origin}/invoices`,
        invoicesToPay.map((invoice) => invoice.id),
        invoicePaymentMethod,
        extraAmount > 0
          ? { amountCents: Math.round(extraAmount * 100), destination: extraPaymentDestination }
          : undefined,
        Math.round(invoicePaymentAmount * 100),
      )
      setCheckoutRecoveryUrl(session.url)
      setCheckoutMessage(`Stripe checkout is ready. If it did not open automatically, tap the green secure ${invoicePaymentMethod === 'ach' ? 'bank' : 'card'} form button.`)
    } catch (error: any) {
      setPendingPayment(null)
      setCheckoutMessage(error.message || 'Secure checkout could not be opened. Check the invoice status before trying again.')
    } finally {
      checkoutRef.current = false
      setCheckoutLoading(false)
    }
  }

  async function handlePaySelected() {
    const invoicesToPay = payableInvoices.filter((invoice) =>
      selectedInvoices.includes(invoice.id)
    )
    if (invoicesToPay.length > 0) reviewPayment(invoicesToPay)
  }

  async function handlePayInvoice(invoice: any) {
    setProcessingInvoiceId(invoice.id)
    try {
      reviewPayment([invoice], Number(invoice.total_due || 0))
    } finally {
      setProcessingInvoiceId('')
    }
  }

  if (loading) {
    return (
      <main className="camper-portal-page">
        <div className="portal-loading">
          <ReceiptText size={34} />
          <p>Opening your account…</p>
        </div>
      </main>
    )
  }

  if (loadError) {
    return (
      <main className="camper-portal-page">
        <div className="portal-loading" role="alert">
          <AlertTriangle size={34} />
          <p>{loadError}</p>
          <button className="portal-loading-retry" type="button" onClick={() => window.location.reload()}>Try again</button>
          <a href="/portal">Back to portal</a>
        </div>
      </main>
    )
  }

  return (
    <main className="camper-account-page">
      <div className="account-shell">
        <header className="account-header">
          <nav className="account-nav" aria-label="Billing navigation">
            <a className="account-brand" href="/portal">
              <img src="/bur-oaks-logo.png" alt="Bur Oaks Campground" />
              <span><strong>Bur Oaks</strong><small>Camper account</small></span>
            </a>
            <a className="account-back" href="/portal">
              <ArrowLeft size={17} /> Back to portal
            </a>
          </nav>

          <div className="account-welcome">
            <div>
              <span className="account-eyebrow"><Leaf size={15} /> Billing & payments</span>
              <h1>Your account, all in one place.</h1>
              <p>
                Review charges, credits, payments, and due dates for{' '}
                {billingSiteAccounts.length > 1 ? `Lots ${billingLotLabel}` : `Lot ${camper?.lot_number || '—'}`}.
              </p>
              {nextScheduledRent && (
                <p><a className="account-rent-shortcut" href="#invoices-due-now" onClick={() => chooseFilter(dueDateTimingBucket(nextScheduledRent.dueDate, today))}>
                  <CalendarDays size={17} /> {formatMoney(nextScheduledRent.amount)} lot rent due {formatDate(nextScheduledRent.dueDate)}
                </a></p>
              )}
            </div>
            <div className="account-balance-card">
              <span>Amount due now</span>
              <strong>{formatMoney(allAmountDueNow)}</strong>
              <small>
                {allDueNowInvoices.length > 0
                  ? `${allDueNowInvoices.length} invoice${allDueNowInvoices.length === 1 ? '' : 's'} due now${allUpcomingInvoices.length ? ` · ${formatMoney(allUpcomingTotal)} upcoming` : ''}`
                  : allUpcomingInvoices.length > 0
                    ? `${formatMoney(allUpcomingTotal)} in future invoices—not due yet`
                    : allOpenInvoices.length > 0
                      ? `${formatMoney(allOpenBalance)} scheduled on ${allOpenInvoices.length} future invoice${allOpenInvoices.length === 1 ? '' : 's'}`
                      : 'No posted invoices due now'}
              </small>
            </div>
          </div>
        </header>

        {allDueNowInvoices.length > 0 && (
          <section className="account-payment-required-banner" aria-label="Payment required">
            <span><AlertTriangle size={27} /></span>
            <div>
              <small>PAYMENT REQUIRED</small>
              <h2>{formatMoney(allAmountDueNow)} is due now.</h2>
              <p>{allDueNowInvoices.length} invoice{allDueNowInvoices.length === 1 ? ' is' : 's are'} ready for payment. Open the matching site below to review it before paying.</p>
            </div>
            <a href={familyBillingAccounts.length ? '#billing-sites-title' : '#invoices-due-now'} onClick={() => chooseFilter(groupedInvoices.late.length ? 'late' : 'due-now')}>View and pay</a>
          </section>
        )}

        <section className="account-summary" aria-label="Account summary">
          <div><span className="account-summary-icon gold"><CircleDollarSign size={21} /></span><span><small>All sites open balance</small><strong>{formatMoney(allOpenBalance)}</strong></span></div>
          <div><span className="account-summary-icon green"><WalletCards size={21} /></span><span><small>All sites unused credit</small><strong>{formatMoney(allUnusedCredit)}</strong>{creditBalance > 0 && <em>{creditDetails.lotRent > 0 ? `${formatMoney(creditDetails.lotRent)} lot rent only` : ''}{creditDetails.lotRent > 0 && creditDetails.general > 0 ? ' · ' : ''}{creditDetails.general > 0 ? `${formatMoney(creditDetails.general)} any bill` : ''}</em>}</span></div>
          <div><span className="account-summary-icon green"><CheckCircle2 size={21} /></span><span><small>All sites paid invoices</small><strong>{allPaidInvoiceCount}</strong></span></div>
          <div><span className="account-summary-icon blue"><FileText size={21} /></span><span><small>All sites history</small><strong>{allBillingInvoices.length}</strong></span></div>
          <div><span className="account-summary-icon plum"><CreditCard size={21} /></span><span><small>Lot {camper?.lot_number || '—'} AutoPay</small><strong>{autoPayStatus.enabled ? 'Active' : 'Not enrolled'}</strong></span></div>
        </section>

        {(rentScheduleGroups.length > 0 || rentScheduleUnavailable) && (
          <section className="billing-sites-overview" aria-labelledby="lot-rent-schedule">
            <div className="family-billing-heading">
              <span><CalendarClock size={22} /></span>
              <div>
                <h2 id="lot-rent-schedule">Upcoming lot rent</h2>
                <p>Scheduled installments appear here before the office posts the invoice. Once posted, the invoice shows the exact balance and payment options.</p>
              </div>
            </div>
            {rentScheduleGroups.length > 0 && (
              <div className="billing-site-summary-grid">
                {rentScheduleGroups.map((account) => (
                  <article className="billing-site-summary" key={account.id}>
                    <header><span>LOT {account.lot_number}</span><strong>Rent installments</strong></header>
                    <dl>
                      {(account.rentSchedule as LotRentScheduleEntry[]).map((entry) => (
                        <div key={entry.invoiceId || entry.dueDate}>
                          <dt>Due {formatDate(entry.dueDate)}</dt>
                          <dd>
                            {formatMoney(entry.amount)} · {entry.status === 'scheduled'
                              ? 'Scheduled'
                              : entry.invoiceId
                                ? <a href={`/invoices/${encodeURIComponent(entry.invoiceId)}`}>{entry.status === 'paid' ? 'Paid' : entry.status === 'processing' ? 'Processing' : 'View invoice'}</a>
                                : 'Invoice posted'}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </article>
                ))}
              </div>
            )}
            {rentScheduleUnavailable && <p role="status">A rent schedule is temporarily unavailable. Refresh to try again.</p>}
          </section>
        )}

        {billingSiteAccounts.length > 1 && (
          <section className="billing-sites-overview" aria-labelledby="billing-sites-title">
            <div className="family-billing-heading">
              <span><UsersRound size={22} /></span>
              <div>
                <small>ALL BILLING ON THIS LOGIN</small>
                <h2 id="billing-sites-title">Lots {billingLotLabel}, together</h2>
                <p>Each site stays separate in the campground records, but every balance, credit, payment, and due date you are authorized to manage is summarized here.</p>
              </div>
            </div>
            <div className="billing-site-summary-grid">
              {billingSiteAccounts.map((account) => {
                const accountInvoices = Array.isArray(account.invoices) ? account.invoices : []
                const open = accountInvoices.filter(isInvoiceOutstanding)
                const next = nextOpenInvoice(accountInvoices)
                const appliedCredit = accountInvoices.reduce((sum: number, invoice: any) => sum + invoiceAdjustmentTotal(invoice, 'account credit applied'), 0)
                const officePayments = accountInvoices.reduce((sum: number, invoice: any) => sum + invoiceAdjustmentTotal(invoice, 'office payment received'), 0)
                const latestOfficePayment = accountInvoices
                  .filter((invoice: any) => invoiceAdjustmentTotal(invoice, 'office payment received') > 0)
                  .sort((left: any, right: any) => String(right.paid_at || '').localeCompare(String(left.paid_at || '')))[0]

                return (
                  <article className="billing-site-summary" key={account.id}>
                    <header>
                      <span>LOT {account.lot_number}</span>
                      <strong>{account.first_name} {account.last_name}</strong>
                    </header>
                    <div className="billing-site-balance">
                      <small>Open balance</small>
                      <strong>{formatMoney(totalInvoiceBalance(open))}</strong>
                    </div>
                    <dl>
                      <div><dt>Next due</dt><dd>{next ? `${formatMoney(next.total_due)} · ${formatDate(next.due_date)}` : 'Nothing due'}</dd></div>
                      {next && <div><dt>For</dt><dd>{next.invoice_type || 'Campground charge'}</dd></div>}
                      <div><dt>Credits applied</dt><dd>{formatMoney(appliedCredit)}</dd></div>
                      <div><dt>Office payments</dt><dd>{formatMoney(officePayments)}</dd></div>
                      {latestOfficePayment?.payment_reference && (
                        <div><dt>Latest payment</dt><dd>{latestOfficePayment.payment_method || 'Office'} #{latestOfficePayment.payment_reference}{latestOfficePayment.paid_at ? ` · ${formatPaymentDate(latestOfficePayment.paid_at)}` : ''}</dd></div>
                      )}
                      {Number(account.accountCredit || 0) > 0 && <div><dt>Unused credit</dt><dd>{formatMoney(account.accountCredit)}</dd></div>}
                    </dl>
                    <a href={account.primary ? '#invoices-due-now' : `#billing-site-${account.id}`}>See this site’s invoices <ArrowRight size={14} /></a>
                  </article>
                )
              })}
            </div>
          </section>
        )}

        <InvoiceSmsOptInAlert
          optedIn={smsOptIn}
          saving={smsSaving}
          message={smsMessage}
          onOptIn={() => saveSmsPreference(true)}
        />

        {smsOptIn && smsMessage && (
          <p className="invoice-sms-success" role="status"><CheckCircle2 size={17} /> {smsMessage}</p>
        )}

        <section className="account-trust-strip" aria-label="Secure payment information">
          <div>
            <span><ShieldCheck size={18} /></span>
            <strong>Secure Stripe checkout</strong>
            <small>Card and ACH bank payments open securely in Stripe. Bur Oaks does not store full card or bank-account numbers.</small>
          </div>
          <div>
            <span><FileText size={18} /></span>
            <strong>Itemized invoices</strong>
            <small>Electric, water/trash, pump-outs, site services, and credits are shown line by line.</small>
          </div>
          <a href="/messages">Question about a bill? Message the office <ArrowRight size={15} /></a>
        </section>

        {familyBillingAccounts.length > 0 && (
          <section className="family-billing-access" aria-labelledby="family-billing-title">
            <div className="family-billing-heading">
              <span><UsersRound size={22} /></span>
              <div>
                <small>AUTHORIZED ACCOUNTS</small>
                <h2 id="family-billing-title">Other sites included on this login</h2>
                <p>These invoices are part of the combined summary above. Profile, messages, documents, and other private portal information remain separate.</p>
              </div>
            </div>

            <div className="family-billing-grid">
              {familyBillingAccounts.map((account) => {
                const accountInvoices = Array.isArray(account.invoices) ? account.invoices : []
                const accountVisibleInvoices = accountInvoices.filter((invoice: any) => !isInvoiceClosed(invoice))
                const accountOpenInvoices = accountInvoices.filter(isInvoiceOutstanding)
                const accountOpenBalance = accountOpenInvoices.reduce(
                  (sum: number, invoice: any) => sum + Number(invoice.total_due || 0),
                  0
                )

                return (
                  <article className="family-billing-card" id={`billing-site-${account.id}`} key={account.id}>
                    <header>
                      <div>
                        <small>YOU ARE AUTHORIZED TO PAY</small>
                        <h3>Site {account.lot_number} — {account.first_name} {account.last_name}</h3>
                      </div>
                      <span><small>Open balance</small><strong>{formatMoney(accountOpenBalance)}</strong></span>
                    </header>

                    {accountVisibleInvoices.length === 0 ? (
                      <p className="family-billing-clear"><CheckCircle2 size={18} /> No invoices for this account yet.</p>
                    ) : (
                      <div className="family-billing-invoices">
                        {accountVisibleInvoices.map((invoice: any) => {
                          const isPaid = isInvoicePaid(invoice)
                          const isProcessing = invoice.status === 'processing'
                          return (
                            <div key={invoice.id}>
                              <span>
                                <small>Invoice #{invoice.invoice_number} · Due {formatDate(invoice.due_date)}</small>
                                <strong>{invoice.invoice_type || 'Campground charge'}</strong>
                                {invoiceAdjustmentTotal(invoice, 'account credit applied') > 0 && <em>Credit applied: {formatMoney(invoiceAdjustmentTotal(invoice, 'account credit applied'))}</em>}
                                {invoiceAdjustmentTotal(invoice, 'office payment received') > 0 && <em>Office payment: {formatMoney(invoiceAdjustmentTotal(invoice, 'office payment received'))}</em>}
                              </span>
                              <strong>{formatMoney(invoice.total_due)}</strong>
                              <div>
                                <a href={`/invoices/${invoice.id}?family=1`}>{isPaid ? 'View receipt' : 'View invoice'}</a>
                                {!isPaid && !isProcessing && (
                                  <button
                                    type="button"
                                    onClick={() => handlePayInvoice(invoice)}
                                    disabled={processingInvoiceId === invoice.id || checkoutLoading}
                                  >
                                    {processingInvoiceId === invoice.id ? 'Opening…' : 'Pay now'}
                                  </button>
                                )}
                                {isPaid && <em>Paid</em>}
                                {isProcessing && <em>{achExpectedLabel(invoice) || 'Processing'}</em>}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <footer className={camper?.sms_opt_in ? 'texts-on' : ''}>
                      <MessageSquareText size={16} />
                      {camper?.sms_opt_in
                        ? `Invoice and due-date texts for Site ${account.lot_number} will also go to every mobile number saved on your household profile.`
                        : 'Turn on Text Alerts below to receive invoice and due-date texts for this account.'}
                    </footer>
                  </article>
                )
              })}
            </div>
          </section>
        )}

        <div className="account-layout">
          <section className="account-panel account-ledger" id="invoices-due-now">
            <div className="account-panel-heading">
              <div><span>WHAT DO I OWE?</span><h2>{filterCopy.title}</h2><p>Tap a box to see exactly what is due and when.</p></div>
            </div>

            <div className="account-due-tabs" role="tablist" aria-label="Show bills and scheduled rent by due date">
              {invoiceFilterOptions.map((option) => {
                const optionInvoices = groupedInvoices[option.key]
                const amount = totalInvoiceBalance(optionInvoices)
                const scheduled = scheduledRentByWindow.get(option.key)
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === option.key}
                    className={`${option.key} ${filter === option.key ? 'active' : ''}`}
                    onClick={() => chooseFilter(option.key)}
                    key={option.key}
                  >
                    <span>{option.label}</span>
                    <strong>{formatMoney(amount)}</strong>
                    <small>{scheduled ? `${optionInvoices.length} posted invoice${optionInvoices.length === 1 ? '' : 's'}` : `${optionInvoices.length} invoice${optionInvoices.length === 1 ? '' : 's'} · ${option.short}`}</small>
                    {scheduled && <small className="account-rent-tab-note">{formatMoney(scheduled.reduce((total, entry) => total + entry.amount, 0))} rent scheduled</small>}
                  </button>
                )
              })}
              {processingInvoices.length > 0 && (
                <button type="button" role="tab" aria-selected={filter === 'processing'} className={`processing ${filter === 'processing' ? 'active' : ''}`} onClick={() => chooseFilter('processing')}>
                  <span>Processing</span>
                  <strong>{formatMoney(totalInvoiceBalance(processingInvoices))}</strong>
                  <small>{processingInvoices.length} bank payment{processingInvoices.length === 1 ? '' : 's'} underway</small>
                </button>
              )}
            </div>

            {visibleScheduledRent.length > 0 && (
              <section className="account-scheduled-rent" aria-labelledby="filtered-rent-title">
                <h3 id="filtered-rent-title">Scheduled lot rent</h3>
                <p>Payment opens when the invoice is posted.</p>
                <ul>
                  {visibleScheduledRent.map((entry) => (
                    <li key={entry.dueDate}>
                      <span>Lot {camper?.lot_number} · Due {formatDate(entry.dueDate)}</span>
                      <strong>{formatMoney(entry.amount)}</strong>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {visiblePayableInvoices.length > 0 && (
              <div className="account-payment-method-choice">
                <strong>How would you like to pay?</strong>
                <div>
                  <button type="button" className={invoicePaymentMethod === 'card' ? 'active' : ''} onClick={() => setInvoicePaymentMethod('card')}>
                    <CreditCard size={17} /> Card
                  </button>
                  <button type="button" className={invoicePaymentMethod === 'ach' ? 'active' : ''} onClick={() => setInvoicePaymentMethod('ach')}>
                    <WalletCards size={17} /> Checking account / ACH
                  </button>
                </div>
                <small>
                  {invoicePaymentMethod === 'ach'
                    ? `Stripe will securely collect your routing and checking-account information. The ${achProcessingFeeLabel.toLowerCase()} is shown before payment. ACH payments can take several business days to confirm.`
                    : `Card selected. Tap Pay by card on the bill below. Stripe's secure card form opens after you review the total, including the ${feeSettings.label.toLowerCase()}.`}
                </small>
              </div>
            )}

            {visiblePayableInvoices.length > 0 && (
              <div className="account-extra-payment">
                <div><strong>Pay any amount toward one bill</strong><small>Select one bill, then enter at least $0.50. You can come back and pay more whenever you want.</small></div>
                <label><span>Payment amount</span><input type="number" min={selectedInvoices.length === 1 ? 0.5 : selectedTotal || 0} max="10000" step="0.01" inputMode="decimal" value={paymentTotal} onChange={(event) => setPaymentTotal(event.target.value)} placeholder={selectedInvoices.length ? formatMoney(selectedTotal) : 'Select a bill first'} /></label>
                {selectedExtraAmount > 0 && <label><span>Put the extra toward</span><select value={extraPaymentDestination} onChange={(event) => setExtraPaymentDestination(event.target.value === 'general' ? 'general' : 'lot_rent')}><option value="lot_rent">Future lot rent only</option><option value="general">Any future bill</option></select></label>}
                {selectedRemaining > 0 && !selectedBelowMinimum && <p><ShieldCheck size={15} /><span><strong>{formatMoney(selectedInvoicePayment)}</strong> will be applied now. That invoice will have <strong>{formatMoney(selectedRemaining)} remaining</strong>.</span></p>}
                {selectedExtraAmount > 0 && <p><ShieldCheck size={15} /><span>Payment covers <strong>{formatMoney(selectedTotal)}</strong>. The <strong>{formatMoney(selectedExtraAmount)} remainder</strong> will be saved for {extraPaymentDestination === 'lot_rent' ? 'future lot rent only' : 'the next bill that becomes due'}.</span></p>}
                {selectedBelowMinimum && <p className="error"><AlertTriangle size={15} /><span>The minimum online payment is <strong>$0.50</strong>.</span></p>}
                {selectedUnderpayment && <p className="error"><AlertTriangle size={15} /><span>To pay part of a bill, choose <strong>one invoice at a time</strong>.</span></p>}
              </div>
            )}

            {visiblePayableInvoices.length > 0 && (
              <div className="account-selection-bar">
                <div>
                  <strong>{selectedInvoices.length || 'No'} selected</strong>
                  <span>{formatMoney(selectedTotal)}</span>
                  {selectedInvoices.length > 0 && (
                    <small className="account-processing-fee-note">
                      {invoicePaymentMethod === 'ach'
                        ? `ACH: ${formatMoney(selectedTotal)} bills${selectedExtraAmount > 0 ? ` + ${formatMoney(selectedExtraAmount)} remainder` : ''} + ${formatMoney(selectedProcessingFee)} fee = ${formatMoney(selectedChargeTotal)}`
                        : `Card: ${formatMoney(selectedTotal)} bills${selectedExtraAmount > 0 ? ` + ${formatMoney(selectedExtraAmount)} remainder` : ''} + ${formatMoney(selectedProcessingFee)} fee = ${formatMoney(selectedChargeTotal)}`}
                    </small>
                  )}
                </div>
                <div>
                  <button type="button" className="account-text-button" onClick={() => setSelectedInvoices(visiblePayableInvoices.map((invoice) => invoice.id))}>Select all shown</button>
                  {selectedInvoices.length > 0 && <button type="button" className="account-text-button" onClick={() => setSelectedInvoices([])}>Clear</button>}
                  <button type="button" className="account-pay-button" onClick={handlePaySelected} disabled={selectedInvoices.length === 0 || selectedUnderpayment || selectedBelowMinimum || checkoutLoading}>
                    <LockKeyhole size={15} /> {checkoutLoading ? 'Opening checkout…' : invoicePaymentMethod === 'ach' ? `Review and Pay by ACH ${formatMoney(selectedChargeTotal)}` : `Review and Pay by card ${formatMoney(selectedChargeTotal)}`}
                  </button>
                </div>
              </div>
            )}

            {checkoutMessage && <p className="account-checkout-message" role="status" aria-live="polite">{checkoutMessage}</p>}

            {visiblePayableInvoices.length > 0 && (
              <div className="account-processing-fee-disclosure">
                <strong>Secure card or ACH payment</strong>
                <span>
                  Choose checking account / ACH to enter bank information securely in Stripe with no card-processing fee.
                  The ACH fee is 0.8% with a $5 maximum and is shown before checkout. Bur Oaks never sees or stores full bank-account numbers.
                </span>
              </div>
            )}

            {visibleInvoices.length === 0 && visibleScheduledRent.length === 0 && (
              <div className="account-empty">
                <CheckCircle2 size={34} />
                <h3>{invoices.length === 0 ? 'No invoices yet' : filterCopy.empty}</h3>
                <p>{invoices.length === 0 ? 'New charges will appear here when they are issued.' : 'Tap another box above to check a different time period.'}</p>
              </div>
            )}

            {visibleInvoices.length > 0 && (
              <div className="account-invoice-list">
                {visibleInvoices.map((invoice) => {
                  const isPaid = invoice.status === 'paid'
                  const isProcessing = invoice.status === 'processing'
                  const isSelected = selectedInvoices.includes(invoice.id)
                  const statusBadge = camperInvoiceStatus(invoice)
                  const processingFee = invoicePaymentMethod === 'card'
                    ? calculateCardProcessingFee(Number(invoice.total_due || 0), feeSettings)
                    : calculateAchProcessingFee(Number(invoice.total_due || 0))
                  const payToday = Number(invoice.total_due || 0) + processingFee
                  const invoiceItems = Array.isArray(invoice.invoice_items)
                    ? invoice.invoice_items
                    : []
                  const visibleItemLines = invoiceItems.length
                    ? invoiceItems.map((item: any) => ({ key: item.id || `${invoice.id}-${item.description}`, ...invoiceLineDetails(item) }))
                    : [{ key: `${invoice.id}-fallback`, ...fallbackInvoiceLine(invoice) }]

                  return (
                    <article className={`account-invoice-row ${isSelected ? 'selected' : ''}`} key={invoice.id}>
                      <div className="account-invoice-check">
                        {isPaid ? (
                          <span><Check size={17} /></span>
                        ) : isProcessing ? (
                          <span className="processing"><Hourglass size={16} /></span>
                        ) : (
                          <label aria-label={`Select invoice ${invoice.invoice_number}`}>
                            <input type="checkbox" checked={isSelected} onChange={() => toggleInvoice(invoice.id)} />
                            <span><Check size={14} /></span>
                          </label>
                        )}
                      </div>
                      <div className="account-invoice-main">
                        <div>
                          <small>Invoice #{invoice.invoice_number}</small>
                          <h3>{invoice.invoice_type || 'Campground charge'}</h3>
                          <div className="account-invoice-items">
                            {visibleItemLines.map((line: any) => (
                              <p key={line.key}>
                                <span>
                                  <b>{line.title}</b>
                                  <em>{line.explanation}</em>
                                </span>
                                <strong>{formatMoney(line.amount)}</strong>
                              </p>
                            ))}
                          </div>
                        </div>
                        <div className="account-due-date"><CalendarDays size={15} /><span><small>Due date</small><strong>{formatDate(invoice.due_date)}</strong></span></div>
                        <div className={`account-invoice-timeline ${statusBadge.className}`}>
                          <span />
                          <div>
                            <strong>{statusBadge.label}</strong>
                            <small>{statusBadge.detail}</small>
                          </div>
                        </div>
                      </div>
                      <div className="account-invoice-total">
                        <strong>{formatMoney(invoice.total_due)}</strong>
                        <span className={statusBadge.className}>
                          {statusBadge.label}
                        </span>
                        {!isPaid && !isProcessing && (
                          <small>
                            {invoicePaymentMethod === 'ach'
                              ? `ACH: ${formatMoney(invoice.total_due)} invoice + ${formatMoney(processingFee)} fee = ${formatMoney(payToday)}`
                              : `Card: ${formatMoney(invoice.total_due)} invoice + ${formatMoney(processingFee)} fee = ${formatMoney(payToday)}`}
                          </small>
                        )}
                      </div>
                      <div className="account-invoice-action">
                        <a className="account-view-invoice" href={`/invoices/${invoice.id}`}>
                          {isPaid ? 'View receipt' : 'View invoice'}
                        </a>
                        {isProcessing ? (
                          <span className="account-processing-mark"><Hourglass size={17} /> {achExpectedLabel(invoice) || 'Processing'} · Do not pay again</span>
                        ) : !isPaid ? (
                          <button type="button" onClick={() => handlePayInvoice(invoice)} disabled={processingInvoiceId === invoice.id || checkoutLoading}>
                            {processingInvoiceId === invoice.id ? 'Opening…' : invoicePaymentMethod === 'ach' ? 'Pay by ACH' : 'Pay by card'} <ChevronRight size={16} />
                          </button>
                        ) : <span className="account-paid-mark"><CheckCircle2 size={21} /></span>}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <aside className="account-panel account-autopay">
            <div className="autopay-heading account-sms-heading">
              <span><MessageSquareText size={20} /></span>
              <div><small>TEXT ALERTS</small><h2>Fast campground updates</h2></div>
            </div>

            <p className="autopay-intro">Get quick non-marketing texts for invoices, payment reminders, account notices, gate updates, utility notices, maintenance updates, sewer pump-outs, office notices, upcoming event reminders, and safety or weather-related operational alerts.</p>

            <label className="autopay-consent account-sms-consent">
              <input
                type="checkbox"
                checked={smsOptIn}
                onChange={(event) => {
                  setSmsOptIn(event.target.checked)
                  saveSmsPreference(event.target.checked)
                }}
                disabled={smsSaving}
              />
              <span>
                <strong>I agree to receive Bur Oaks Campground text alerts</strong>
                <small>
                  By checking this box, I agree to receive recurring, non-marketing SMS messages from Bur Oaks Campground at every mobile number saved on this household profile about invoices and payment reminders for my site and any family sites I am authorized to pay, account notices, maintenance updates, sewer pump-out updates, gate notices, utility notices, office notices, upcoming event reminders (including Wednesday reminders for events within the next two weeks), safety notices, weather-related operational alerts, and other campground account or operations notices. I confirm I have permission to enroll each saved household number. Message frequency varies. Message and data rates may apply. Any saved number can reply STOP to turn off only that number; other saved numbers remain enrolled. Consent is optional and is not a condition of campground service. <a href="/sms-terms">SMS Terms</a> · <a href="/privacy">Privacy Policy</a>
                </small>
              </span>
            </label>

            {smsMessage && <p className="autopay-message">{smsMessage}</p>}

            <div className="autopay-security account-sms-note"><LockKeyhole size={15} /><span>Your SMS opt-in, phone number, and text consent are not sold or shared with third parties or affiliates for marketing. <a href="/sms-terms">SMS Terms</a> · <a href="/privacy">Privacy Policy</a> · <a href="/sms-consent">SMS consent</a></span></div>
            <div className="account-sms-obligation-note">
              SMS consent is optional and is not required to stay at Bur Oaks or use the camper portal. Text alerts are courtesy reminders only. Turning texts off does not remove payment obligations, campground rules, lease notices, or other account responsibilities.
            </div>

            <div className="account-side-divider" />

            <div className="autopay-heading">
              <span><Sparkles size={20} /></span>
              <div><small>AUTOPAY</small><h2>{autoPayStatus.enabled ? 'You’re enrolled' : 'Make payments effortless'}</h2></div>
            </div>

            {autoPayStatus.enabled ? (
              <div className="autopay-active-card">
                <span className="autopay-active-dot"><Check size={14} /></span>
                <div><strong>AutoPay is active</strong><small>{planLabel(autoPayStatus.preference)}</small></div>
              </div>
            ) : (
              <p className="autopay-intro">Save a card or bank account securely with Stripe and eligible invoices can be paid automatically when issued.</p>
            )}

            {autoPayStatus.card && (
              <div className="autopay-card-preview">
                <CreditCard size={23} />
                <div><small>{String(autoPayStatus.card.brand).toUpperCase()}</small><strong>•••• {autoPayStatus.card.last4}</strong></div>
                <span>{autoPayStatus.card.expMonth}/{autoPayStatus.card.expYear}</span>
              </div>
            )}

            {autoPayStatus.bank && (
              <div className="autopay-card-preview">
                <WalletCards size={23} />
                <div><small>ACH BANK ACCOUNT</small><strong>{autoPayStatus.bank.bankName || 'Bank account'} •••• {autoPayStatus.bank.last4}</strong></div>
                <span>{autoPayStatus.bank.accountType || 'ACH'}</span>
              </div>
            )}

            <label className="autopay-field">
              <span>Choose what to pay automatically</span>
              <select value={autoPayPreference} onChange={(event) => { setAutoPayPreference(event.target.value as AutoPayPreference); setAutoPayConsent(false) }}>
                <option value="electric">Electric bills</option>
                <option value="rent">Quarterly lot rent</option>
                <option value="both">Electric bills and quarterly lot rent</option>
              </select>
            </label>

            <label className="autopay-field">
              <span>Choose AutoPay method</span>
              <select value={autoPayPaymentMethod} onChange={(event) => { setAutoPayPaymentMethod(event.target.value as AutoPayPaymentMethod); setAutoPayConsent(false) }}>
                <option value="card">Credit / debit card</option>
                <option value="ach">Bank account / ACH</option>
              </select>
            </label>

            <label className="autopay-consent">
              <input type="checkbox" checked={autoPayConsent} onChange={(event) => setAutoPayConsent(event.target.checked)} />
              <span>
                <strong>Authorize future charges</strong>
                <small>
                  {autoPayPaymentMethod === 'ach'
                    ? 'I authorize Bur Oaks to debit my bank account for eligible invoices under the plan above. ACH payments can take several business days to confirm.'
                    : 'I authorize card charges for the plan above. Electric usage varies and lot rent uses my current rate.'}
                </small>
              </span>
            </label>

            <button type="button" className="autopay-primary" onClick={enrollInAutoPay} disabled={autoPayLoading}>
              <ShieldCheck size={17} /> {autoPayLoading ? 'Opening Stripe…' : autoPayStatus.enabled ? 'Update AutoPay' : 'Set up AutoPay'}
            </button>

            {autoPayStatus.enabled && <button type="button" className="autopay-disable" onClick={turnOffAutoPay} disabled={autoPayLoading}>Turn off AutoPay</button>}
            {autoPayMessage && <p className="autopay-message">{autoPayMessage}</p>}

            <div className="autopay-security"><LockKeyhole size={15} /><span>Payment details are handled securely by Stripe. Bank AutoPay may require bank verification and is marked paid after Stripe confirms it.</span></div>
          </aside>
        </div>

        <footer className="account-footer">
          <span>Bur Oaks Campground · Lot {camper?.lot_number || '—'}</span>
          <span><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span>
        </footer>
        {pendingPayment && (() => {
          const invoiceTotal = pendingPayment.invoices.reduce((sum, item) => sum + Number(item.total_due || 0), 0)
          const invoicePaymentAmount = Math.min(invoiceTotal, pendingPayment.requestedTotal)
          const remainingAfterPayment = Math.max(0, invoiceTotal - invoicePaymentAmount)
          const extraAmount = Math.max(0, pendingPayment.requestedTotal - invoiceTotal)
          const fee = invoicePaymentMethod === 'card'
            ? calculateCardProcessingFee(pendingPayment.requestedTotal, feeSettings)
            : calculateAchProcessingFee(pendingPayment.requestedTotal)
          return <PaymentReviewDialog
            open
            paymentMethod={invoicePaymentMethod}
            invoiceCount={pendingPayment.invoices.length}
            invoiceTotal={invoiceTotal}
            invoicePaymentAmount={invoicePaymentAmount}
            remainingAfterPayment={remainingAfterPayment}
            extraAmount={extraAmount}
            extraDestination={extraPaymentDestination}
            processingFee={fee}
            chargeTotal={pendingPayment.requestedTotal + fee}
            loading={checkoutLoading}
            checkoutUrl={checkoutRecoveryUrl}
            onCancel={() => { setPendingPayment(null); setCheckoutRecoveryUrl('') }}
            onConfirm={startReviewedPayment}
          />
        })()}
      </div>
    </main>
  )
}
