'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  Clock3,
  DoorOpen,
  ExternalLink,
  FileCheck2,
  FileWarning,
  History,
  ListChecks,
  LoaderCircle,
  ReceiptText,
  Save,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react'
import { supabase } from '../../../lib/supabase'
import { isOperationalCamper } from '../../../lib/camper-records'
import { effectiveRenewalStatus } from '../../../lib/renewal-document-status'
import { hasSecureRenewalSignature } from '../../../lib/renewal-signature'
import { renewalOfficeReviewDate, renewalResponseCountdownLabel, renewalResponseDaysRemaining, renewalResponseDueDate, renewalSendDate } from '../../../lib/renewal-timeline'
import { isDocumentDeliveryExcluded } from '../../../lib/document-delivery-exemptions'
import type { AccountPolicy } from '../../../lib/account-policies'

type Camper = {
  id: string
  first_name?: string | null
  last_name?: string | null
  second_profile_first_name?: string | null
  second_profile_last_name?: string | null
  lot_number?: string | null
  role?: string | null
  rent_payment_plan?: 'quarterly' | 'semiannual' | null
}

type RenewalStatus = 'Not Started' | 'Awaiting Response' | 'Renewing' | 'Camper Leaving' | 'Campground Not Renewing'

type Renewal = {
  id: string
  camper_id: string
  lot_number?: string | null
  contract_start_date?: string | null
  contract_end_date?: string | null
  renewal_sent_at?: string | null
  status: RenewalStatus
  decision_recorded_at?: string | null
  renewal_document_id?: string | null
  automation_error?: string | null
  auto_send_approved?: boolean
  auto_send_approved_at?: string | null
  review_notified_at?: string | null
  notes?: string | null
  updated_at?: string | null
  annual_rent?: number | null
  rent_payment_plan?: 'quarterly' | 'semiannual' | null
}

type SavedRenewal = Renewal & {
  renewalRentSchedule?: {
    status?: string
    created?: number
    skipped?: number
    paymentPlan?: 'quarterly' | 'semiannual'
  } | null
}

type RenewalDocument = {
  id: string
  camper_id?: string | null
  document_name?: string | null
  document_type?: string | null
  signature_status?: string | null
  signed_at?: string | null
  signed_name?: string | null
  second_signed_name?: string | null
  requires_two_signatures?: boolean | null
  signature_record_hash?: string | null
  second_signature_record_hash?: string | null
}

type Draft = {
  annual_month: string
  annual_day: string
  renewal_sent_at: string
  status: RenewalStatus
  notes: string
  annual_rent: string
}

type View = 'Action' | 'Openings' | 'All' | 'Setup' | 'ToSend' | 'Sent'
type SiteHistoryTab = 'activity' | 'care' | 'payments'

type SiteCareNotice = {
  id: string
  title: string
  message?: string | null
  priority?: string | null
  status?: string | null
  due_date?: string | null
  created_at?: string | null
}

type PaymentRecord = {
  id: string
  invoice_number?: string | null
  invoice_type?: string | null
  total_due?: number | null
  late_fee?: number | null
  due_date?: string | null
  status?: string | null
  paid_at?: string | null
  payment_method?: string | null
  created_at?: string | null
  is_late?: boolean
}

type SiteHistory = {
  camper: Camper & { email?: string | null; phone?: string | null }
  notices: SiteCareNotice[]
  invoices: PaymentRecord[]
  activity: Array<{ id: string; type: string; title: string; detail?: string | null; date?: string | null }>
  usage: {
    totalKwh: number
    readingCount: number
    usageBand: 'No data' | 'Not at all' | 'A little' | 'Sometimes' | 'Often' | 'A lot'
    signal: 'regular' | 'low' | 'no_activity' | 'no_data'
    signalLabel: string
    signalDetail: string
    consecutiveLowSeasonCount: number
    peerPercentile: number | null
  } | null
  summary: {
    totalInvoices: number
    paidInvoices: number
    lateInvoices: number
    openBalance: number
    totalNotices: number
    activeNotices: number
    activityItems: number
  }
}

const statuses: RenewalStatus[] = ['Not Started', 'Awaiting Response', 'Renewing', 'Camper Leaving', 'Campground Not Renewing']
const statusLabels: Record<RenewalStatus, string> = {
  'Not Started': 'Not Started',
  'Awaiting Response': 'Awaiting Camper Response',
  'Renewing': 'Camper Signed — Renewal Complete',
  'Camper Leaving': 'Camper Chose Not to Renew',
  'Campground Not Renewing': 'Campground Decision — Renewal Not Offered',
}
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function camperName(camper: Camper) {
  return `${camper.first_name || ''} ${camper.last_name || ''}`.trim() || 'Camper'
}

function householdFirstNames(camper: Camper) {
  return Array.from(new Set([camper.first_name, camper.second_profile_first_name].map((value) => String(value || '').trim()).filter(Boolean))).join(' and ') || 'Camper'
}

function nonRenewalPreview(camper: Camper, contractEndDate: string) {
  const lot = camper.lot_number || 'your seasonal site'
  const endDate = formatDate(contractEndDate)
  return [
    `Dear ${householdFirstNames(camper)},`,
    'Thank you for being part of the Bur Oaks Campground community. We have appreciated having you with us.',
    `After careful consideration, Bur Oaks Campground has decided to move in a different direction and will not offer a renewal of your seasonal site agreement for Site ${lot} when your current agreement expires on ${endDate}.`,
    `Please remove your camper and all personal belongings that are not permanently affixed to the site no later than ${endDate}. After those items are removed, the site must be left in a clean, safe, camping-ready condition.`,
    'As provided in the seasonal agreement, all permanent improvements and anything affixed to the ground are and remain the property of Bur Oaks Campground. This includes, without limitation, decks, patios, utility connections, rock or stone, landscaping, bushes, trees, and other plantings. These items must not be removed, altered, sold, or damaged without prior written authorization from Bur Oaks Campground.',
    'Any cleanup, removal, repair, storage, or disposal required after the agreement ends may be charged to your account in accordance with your seasonal agreement and campground policies.',
    'Your current agreement and campground responsibilities remain in effect through the expiration date. Please contact Anthony at 618-882-8063 to coordinate your move-out and final site inspection or if you have any questions.',
    'Sincerely,\nBur Oaks Campground',
  ]
}

function todayISO() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function shiftDate(value: string, months = 0, days = 0) {
  if (!value) return ''
  const [year, month, day] = value.split('-').map(Number)
  const target = new Date(year, month - 1 + months, 1, 12)
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate()
  target.setDate(Math.min(day, lastDay) + days)
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`
}

function formatDate(value?: string | null) {
  if (!value) return 'Not set'
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function formatDateTime(value?: string | null) {
  if (!value) return 'Not recorded'
  return new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function formatMoney(value?: number | null) {
  return Number(value || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

function renewalDocumentSummary(document?: RenewalDocument) {
  if (!document) return 'The linked renewal document could not be found.'
  const status = String(document.signature_status || '').toLowerCase()
  const signers = [document.signed_name, document.second_signed_name].filter(Boolean).join(' and ')
  if (status === 'signed' && !hasSecureRenewalSignature(document)) return 'Signature record is incomplete. A typed legal name, consent, date, and secure signature proof are required before this renewal is accepted.'
  if (status === 'signed') return `Fully signed${signers ? ` by ${signers}` : ''} on ${formatDateTime(document.signed_at)}. No office confirmation is required.`
  if (status === 'pending_second_signature') return `Partly signed${signers ? ` by ${signers}` : ''}; waiting for the second signer.`
  if (status === 'declined') return 'The camper chose not to renew. The decision is saved with this record.'
  if (status === 'not_required') return 'Portal copy closed—the office recorded the signed renewal from the previous system.'
  return 'Unsigned—the camper has not completed or declined this renewal yet.'
}

function formatAnnualDate(value?: string | null) {
  if (!value) return 'Not set'
  return new Date(`2000-${value.slice(5)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
}

function monthLabel(value: string) {
  return new Date(`${value}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}

function nextAnnualDate(monthValue: string, dayValue: string) {
  const month = Number(monthValue)
  const day = Number(dayValue)
  if (!month || !day) return ''
  const today = todayISO()
  const year = Number(today.slice(0, 4))
  const date = new Date(year, month - 1, day, 12)
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return ''
  const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return candidate >= today ? candidate : `${year + 1}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function annualContractDate(record?: Renewal) {
  const savedDate = record?.contract_end_date || record?.contract_start_date || ''
  if (!savedDate) return ''
  return nextAnnualDate(String(Number(savedDate.slice(5, 7))), String(Number(savedDate.slice(8, 10))))
}

function draftFrom(record?: Renewal, inferredAnnualRent = 0): Draft {
  const annualDate = annualContractDate(record)
  return {
    annual_month: annualDate ? String(Number(annualDate.slice(5, 7))) : '',
    annual_day: annualDate ? String(Number(annualDate.slice(8, 10))) : '',
    renewal_sent_at: record?.renewal_sent_at || '',
    status: record?.status || 'Not Started',
    notes: record?.notes || '',
    annual_rent: Number(record?.annual_rent || inferredAnnualRent || 0) > 0 ? String(Number(record?.annual_rent || inferredAnnualRent)) : '',
  }
}

export default function AdminRenewalsPage() {
  const [campers, setCampers] = useState<Camper[]>([])
  const [renewals, setRenewals] = useState<Renewal[]>([])
  const [renewalDocuments, setRenewalDocuments] = useState<RenewalDocument[]>([])
  const [policies, setPolicies] = useState<AccountPolicy[]>([])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [expanded, setExpanded] = useState('')
  const [view, setView] = useState<View>('Action')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState('')
  const [feedback, setFeedback] = useState('')
  const [selectedSiteId, setSelectedSiteId] = useState('')
  const [siteHistory, setSiteHistory] = useState<SiteHistory | null>(null)
  const [siteHistoryTab, setSiteHistoryTab] = useState<SiteHistoryTab>('care')
  const [siteHistoryLoading, setSiteHistoryLoading] = useState(false)
  const [siteHistoryError, setSiteHistoryError] = useState('')
  const [siteDecisionMessage, setSiteDecisionMessage] = useState('')
  const [repairAnnualRent, setRepairAnnualRent] = useState('')
  const [previousSystemConfirmId, setPreviousSystemConfirmId] = useState('')
  const [rentDuePreviewCount, setRentDuePreviewCount] = useState<number | null>(null)
  const [rentDuePolicyWorking, setRentDuePolicyWorking] = useState(false)
  const openedLinkedRecord = useRef(false)

  useEffect(() => { loadPage() }, [])

  useEffect(() => {
    if (loading || openedLinkedRecord.current) return
    const camperId = new URLSearchParams(window.location.search).get('camper')?.trim() || ''
    if (!camperId) return

    openedLinkedRecord.current = true
    const camper = campers.find((item) => item.id === camperId)
    if (camper) void openSiteHistory(camper)
    else setFeedback('The camper attached to this renewal notice could not be found.')
  }, [campers, loading])

  useEffect(() => {
    if (!selectedSiteId) return
    const body = document.body
    const root = document.documentElement
    const scrollY = window.scrollY
    const previousBodyPosition = body.style.position
    const previousBodyTop = body.style.top
    const previousBodyWidth = body.style.width
    const previousBodyOverflow = body.style.overflow
    const previousRootOverflow = root.style.overflow
    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.width = '100%'
    body.style.overflow = 'hidden'
    root.style.overflow = 'hidden'
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedSiteId('')
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      body.style.position = previousBodyPosition
      body.style.top = previousBodyTop
      body.style.width = previousBodyWidth
      body.style.overflow = previousBodyOverflow
      root.style.overflow = previousRootOverflow
      window.scrollTo(0, scrollY)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [selectedSiteId])

  async function loadPage() {
    setLoading(true)
    setLoadError('')
    const session = await supabase.auth.getSession()
    const token = session.data.session?.access_token
    if (token) {
      await fetch('/api/admin-renewals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'reconcile' }),
      }).catch(() => null)
    }
    const [camperResult, renewalResult, documentResult, lotResult, rentInvoiceResult, policyResult] = await Promise.all([
      supabase.from('campers').select('id,first_name,last_name,second_profile_first_name,second_profile_last_name,lot_number,role,rent_payment_plan').eq('active', true).order('lot_number', { ascending: true }),
      supabase.from('season_renewals').select('*').order('contract_end_date', { ascending: true, nullsFirst: false }),
      supabase.from('documents').select('id,camper_id,document_name,document_type,signature_status,signed_at,signed_name,second_signed_name,requires_two_signatures,signature_record_hash,second_signature_record_hash'),
      supabase.from('lots').select('lot_number,lot_rent_amount'),
      supabase.from('invoices').select('camper_id,subtotal,due_date,invoice_type').ilike('invoice_type', '%rent%').order('due_date', { ascending: false }),
      supabase.from('camper_account_policies').select('*').eq('active', true),
    ])

    if (camperResult.error || renewalResult.error || documentResult.error || lotResult.error || rentInvoiceResult.error || policyResult.error) {
      setLoadError('Renewal records could not be loaded completely. Forecast counts and action lists are hidden until the office can reconnect.')
      setLoading(false)
      return
    }

    const activeCampers = (camperResult.data || []).filter(isOperationalCamper)
    const records = (renewalResult.data || []) as Renewal[]
    const lotRates = new Map((lotResult.data || []).map((lot) => [String(lot.lot_number || '').trim().toUpperCase(), Number(lot.lot_rent_amount || 0)]))
    const latestRentInvoice = new Map<string, number>()
    for (const invoice of rentInvoiceResult.data || []) {
      const camperId = String(invoice.camper_id || '')
      if (camperId && !latestRentInvoice.has(camperId) && Number(invoice.subtotal || 0) > 0) latestRentInvoice.set(camperId, Number(invoice.subtotal))
    }
    const inferredAnnualRent = (camper: Camper) => {
      const savedLotRate = lotRates.get(String(camper.lot_number || '').trim().toUpperCase()) || 0
      if (savedLotRate > 0) return savedLotRate
      const installment = latestRentInvoice.get(camper.id) || 0
      return installment * (camper.rent_payment_plan === 'quarterly' ? 4 : 2)
    }
    setCampers(activeCampers)
    setPolicies((policyResult.data || []) as AccountPolicy[])
    setRenewals(records)
    setRenewalDocuments((documentResult.data || []) as RenewalDocument[])
    setDrafts(Object.fromEntries(activeCampers.map((camper) => [camper.id, draftFrom(records.find((record) => record.camper_id === camper.id), inferredAnnualRent(camper))])))
    setLoading(false)
  }

  async function openSiteHistory(camper: Camper) {
    setSelectedSiteId(camper.id)
    setSiteHistory(null)
    setSiteHistoryTab('activity')
    setSiteHistoryError('')
    setSiteDecisionMessage('')
    setRepairAnnualRent('')
    setSiteHistoryLoading(true)

    try {
      const sessionResult = await Promise.race([
        supabase.auth.getSession(),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('Your login check took too long. Please try again.')), 7000)),
      ])
      const token = sessionResult.data.session?.access_token
      if (!token) throw new Error('Your login has expired. Please sign in again.')

      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 12000)
      try {
        const response = await fetch(`/api/admin-site-history?camperId=${encodeURIComponent(camper.id)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        const result = await response.json().catch(() => null)
        if (!response.ok || !result?.camper) throw new Error(result?.error || 'Site history could not be loaded.')
        setSiteHistory(result as SiteHistory)
      } finally {
        window.clearTimeout(timer)
      }
    } catch (error) {
      setSiteHistoryError(error instanceof DOMException && error.name === 'AbortError'
        ? 'Site history took too long to load. Please try again.'
        : error instanceof Error ? error.message : 'Site history could not be loaded.')
    } finally {
      setSiteHistoryLoading(false)
    }
  }

  function openRenewalEditor(camperId: string) {
    setSelectedSiteId('')
    setView('All')
    setExpanded(camperId)
    window.setTimeout(() => document.getElementById(`renewal-${camperId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
  }

  function updateDraft(camperId: string, field: keyof Draft, value: string) {
    setDrafts((current) => ({
      ...current,
      [camperId]: { ...(current[camperId] || draftFrom()), [field]: value },
    }))
  }

  async function saveThroughAdminApi(camper: Camper, action: 'save' | 'approve' | 'decline' | 'clear' | 'mark-sent' | 'send-nonrenewal' | 'signed-previous-system' | 'confirm-signature-exempt', documentId = '') {
    const existing = renewals.find((record) => record.camper_id === camper.id)
    const draft = drafts[camper.id] || draftFrom(existing)
    const existingDecision = existing?.status === 'Campground Not Renewing'
      || existing?.status === 'Camper Leaving'
      || existing?.status === 'Renewing'
      || Boolean(existing?.auto_send_approved)
    const firstDecisionReason = action === 'approve' && !existingDecision
      ? 'Renewal approved during annual renewal review.'
      : action === 'decline' && !existingDecision
        ? 'Campground decision recorded during annual renewal review: renewal not offered.'
        : ''
    const promptByAction: Partial<Record<typeof action, string>> = {
      approve: 'Why are you changing this site’s renewal decision to Approve?',
      decline: 'Why are you changing this site’s renewal decision to Do Not Renew?',
      clear: 'Why are you undoing this renewal decision?',
      save: 'Add a short note explaining this renewal update.',
      'mark-sent': 'Add a short note explaining why this renewal is being marked sent.',
      'send-nonrenewal': 'Add a short note for sending this non-renewal notice.',
      'signed-previous-system': 'Add a short note confirming the previous-system signature.',
      'confirm-signature-exempt': 'Add a short note explaining why no signature is required.',
    }
    const reason = firstDecisionReason || window.prompt(`${promptByAction[action]} This note becomes permanent history for Lot ${camper.lot_number || '—'}.`, '')?.trim() || ''
    if (reason.length < 5) throw new Error('Enter a clear note before saving this renewal action.')
    const sessionResult = await Promise.race([
      supabase.auth.getSession(),
      new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('Your login check timed out. Please refresh and try again.')), 7000)),
    ])
    const token = sessionResult.data.session?.access_token
    if (!token) throw new Error('Your login has expired. Please sign in again.')

    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch('/api/admin-renewals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action,
          camperId: camper.id,
          annualMonth: draft.annual_month,
          annualDay: draft.annual_day,
          renewalSentAt: draft.renewal_sent_at,
          status: draft.status,
          notes: draft.notes,
          rentPaymentPlan: camper.rent_payment_plan === 'quarterly' ? 'quarterly' : 'semiannual',
          annualRent: Number(draft.annual_rent),
          reason,
          ...(action === 'signed-previous-system' ? { confirmed: true } : {}),
          ...(documentId ? { documentId } : {}),
        }),
        signal: controller.signal,
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result?.renewal) throw new Error(result?.error || 'The renewal could not be saved.')
      return {
        ...result.renewal,
        renewalRentSchedule: result.renewalRentSchedule || null,
      } as SavedRenewal
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error('Saving took too long. Nothing was changed—please try again.')
      }
      throw error
    } finally {
      window.clearTimeout(timer)
    }
  }

  async function recordSignatureExemptRenewal(camper: Camper) {
    setSaving(camper.id)
    setFeedback('')
    try {
      const saved = await saveThroughAdminApi(camper, 'confirm-signature-exempt')
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      setFeedback(`Lot ${camper.lot_number || '—'} is recorded as renewing without a signature. No document or rent invoices were created.`)
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The signature-exempt renewal could not be saved.')
    } finally {
      setSaving('')
    }
  }

  async function repairRentSchedule(camper: Camper) {
    const annualRent = Number(repairAnnualRent.replace(/[$,\s]/g, ''))
    if (!Number.isFinite(annualRent) || annualRent <= 0) {
      setSiteDecisionMessage('Enter a valid annual lot-rent amount.')
      return
    }

    setSaving(camper.id)
    setSiteDecisionMessage('Repairing the rent schedule…')
    try {
      const sessionResult = await supabase.auth.getSession()
      const token = sessionResult.data.session?.access_token
      if (!token) throw new Error('Your login has expired. Please sign in again.')

      const response = await fetch('/api/admin-renewals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'repair-rent-schedule', camperId: camper.id, annualRent }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result?.renewalRentSchedule) throw new Error(result?.error || 'The rent schedule could not be repaired.')

      const created = Number(result.renewalRentSchedule.created || 0)
      const skipped = Number(result.renewalRentSchedule.skipped || 0)
      setSiteDecisionMessage(`Rent schedule fixed. ${created} invoice${created === 1 ? '' : 's'} created${skipped ? ` and ${skipped} existing invoice${skipped === 1 ? '' : 's'} left unchanged` : ''}.`)
      await loadPage()
    } catch (error) {
      setSiteDecisionMessage(error instanceof Error ? error.message : 'The rent schedule could not be repaired.')
    } finally {
      setSaving('')
    }
  }

  async function alignOpenRentDueDates() {
    setRentDuePolicyWorking(true)
    setFeedback('')
    try {
      const sessionResult = await supabase.auth.getSession()
      const token = sessionResult.data.session?.access_token
      if (!token) throw new Error('Your login has expired. Please sign in again.')

      const applying = Number(rentDuePreviewCount || 0) > 0
      const response = await fetch('/api/admin-renewals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: applying ? 'normalize-rent-due-dates' : 'preview-rent-due-dates' }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || 'The lot-rent due dates could not be reviewed.')

      if (!applying) {
        const candidates = Number(result?.candidates || 0)
        setRentDuePreviewCount(candidates)
        setFeedback(candidates
          ? `${candidates} open lot-rent invoice${candidates === 1 ? '' : 's'} need alignment. Tap “Apply to ${candidates} invoices” to make the change. Paid history and all non-rent bills will stay untouched.`
          : 'Every open lot-rent invoice already follows the contract-date due-date policy.')
        return
      }

      const changed = Number(result?.changed || 0)
      setRentDuePreviewCount(null)
      setFeedback(`${changed} open lot-rent invoice${changed === 1 ? '' : 's'} updated. Contract dates on days 1–15 are due on the 1st of that month; dates on days 16–31 are due on the 1st of the next month.`)
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The lot-rent due dates could not be updated.')
    } finally {
      setRentDuePolicyWorking(false)
    }
  }

  async function saveRenewal(camper: Camper, markSent = false) {
    setSaving(camper.id)
    setFeedback('')
    try {
      const saved = await saveThroughAdminApi(camper, markSent ? 'mark-sent' : 'save')
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      setFeedback(markSent ? `Renewal marked sent for Lot ${camper.lot_number || '—'}.` : `Annual contract date saved for Lot ${camper.lot_number || '—'}. It will roll forward automatically each year.`)
      setExpanded('')
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The renewal could not be saved.')
    } finally {
      setSaving('')
    }
  }

  async function recordPreviousSystemSignature(camper: Camper) {
    const renewal = renewals.find((record) => record.camper_id === camper.id)
    const cycleYear = String(renewal?.contract_end_date || '').slice(0, 4)
    const signedRenewalOnFile = renewalDocuments.find((document) => document.camper_id === camper.id
        && hasSecureRenewalSignature(document)
        && /renewal/i.test(`${document.document_name || ''} ${document.document_type || ''}`)
        && (!cycleYear || `${document.document_name || ''} ${document.document_type || ''}`.includes(cycleYear)))
    const linkedDocument = signedRenewalOnFile
      || renewalDocuments.find((document) => document.id === renewal?.renewal_document_id)
    if (!linkedDocument) {
      setFeedback('The linked portal renewal could not be found.')
      return
    }
    if (previousSystemConfirmId !== camper.id) {
      setPreviousSystemConfirmId(camper.id)
      setFeedback(`Review Lot ${camper.lot_number || '—'}, then tap “Confirm old-system signature.” Only the unsigned portal copy and its reminders will close.`)
      return
    }

    setSaving(camper.id)
    setFeedback('')
    try {
      const saved = await saveThroughAdminApi(camper, 'signed-previous-system', linkedDocument.id)
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setRenewalDocuments((current) => current.map((document) => document.id === linkedDocument.id && document.signature_status !== 'signed' ? { ...document, signature_status: 'not_required' } : document))
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      const schedule = saved.renewalRentSchedule
      const scheduleMessage = schedule?.status === 'continued'
        ? ` ${schedule.created || 0} future ${schedule.paymentPlan === 'quarterly' ? 'quarterly' : 'half-payment'} invoice${schedule.created === 1 ? '' : 's'} created; ${schedule.skipped || 0} already existed.`
        : schedule?.status === 'preserved-existing'
          ? ' The signed renewal already on file is linked; no new form or rent invoices were created.'
        : schedule?.status === 'no-prior-schedule'
          ? ' The payment schedule needs office review because annual rent is missing and prior invoices were incomplete.'
          : schedule?.status === 'failed'
            ? ' The payment schedule needs office review; an alert was created.'
            : ''
      setFeedback(`Lot ${camper.lot_number || '—'} is recorded as renewing from the previous system. The duplicate portal copy and reminders are closed.${scheduleMessage}`)
      setPreviousSystemConfirmId('')
      setExpanded('')
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The previous-system signature could not be recorded.')
    } finally {
      setSaving('')
    }
  }

  async function setSendDecision(camper: Camper, approve: boolean) {
    const current = renewals.find((record) => record.camper_id === camper.id)
    if (current?.status === 'Renewing') {
      setSiteDecisionMessage('This camper already completed the renewal. No office approval is needed for this cycle, and the signed record stays protected.')
      return
    }
    if (current?.status === 'Camper Leaving') {
      setSiteDecisionMessage('This camper already chose not to renew. Their decision is saved and cannot be replaced by an office pre-send decision.')
      return
    }
    if (current?.renewal_sent_at) {
      setSiteDecisionMessage(`This renewal was already delivered on ${formatDate(current.renewal_sent_at)}. The pre-send approval window is closed, so no duplicate renewal will be created.`)
      return
    }
    setSaving(camper.id)
    setFeedback('')
    setSiteDecisionMessage('')
    try {
      const saved = await saveThroughAdminApi(camper, approve ? 'approve' : 'decline')
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      const decisionMessage = approve
        ? `Lot ${camper.lot_number || '—'} is approved. The renewal will send automatically on schedule.`
        : `Lot ${camper.lot_number || '—'} is marked “Campground Decision — Renewal Not Offered.” No camper notice was sent. Your phone will be alerted when the letter reaches its scheduled review date.`
      setFeedback(decisionMessage)
      setSiteDecisionMessage(decisionMessage)
      setExpanded('')
    } catch (error) {
      const decisionError = error instanceof Error ? error.message : 'The decision could not be saved.'
      setFeedback(decisionError)
      setSiteDecisionMessage(decisionError)
    } finally {
      setSaving('')
    }
  }

  async function clearSendDecision(camper: Camper) {
    setSaving(camper.id)
    setFeedback('')
    setSiteDecisionMessage('')
    try {
      const saved = await saveThroughAdminApi(camper, 'clear')
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      const decisionMessage = `Lot ${camper.lot_number || '—'} is back to undecided. No automatic renewal is approved.`
      setFeedback(decisionMessage)
      setSiteDecisionMessage(decisionMessage)
    } catch (error) {
      const decisionError = error instanceof Error ? error.message : 'The decision could not be cleared.'
      setFeedback(decisionError)
      setSiteDecisionMessage(decisionError)
    } finally {
      setSaving('')
    }
  }

  async function sendCampgroundNonRenewal(camper: Camper) {
    if (!window.confirm(`Send the approved non-renewal letter for Lot ${camper.lot_number || '—'} to every saved profile email address now?`)) return
    setSaving(camper.id)
    setFeedback('')
    try {
      const saved = await saveThroughAdminApi(camper, 'send-nonrenewal')
      setRenewals((current) => [...current.filter((record) => record.camper_id !== camper.id), saved])
      setDrafts((current) => ({ ...current, [camper.id]: draftFrom(saved) }))
      setFeedback(`The campground non-renewal letter for Lot ${camper.lot_number || '—'} was sent to all saved profile email addresses.`)
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The non-renewal letter could not be sent.')
    } finally {
      setSaving('')
    }
  }

  const rows = useMemo(() => {
    const today = todayISO()
    return campers.map((camper) => {
      const storedRenewal = renewals.find((record) => record.camper_id === camper.id)
      const linkedDocument = renewalDocuments.find((document) => document.id === storedRenewal?.renewal_document_id)
      const linkedStatus = linkedDocument?.signature_status === 'signed' && !hasSecureRenewalSignature(linkedDocument)
        ? 'pending'
        : linkedDocument?.signature_status
      const effectiveStatus = storedRenewal
        ? (storedRenewal.renewal_sent_at && storedRenewal.status === 'Not Started'
            ? 'Awaiting Response'
            : effectiveRenewalStatus(storedRenewal.status, linkedStatus)) as RenewalStatus
        : undefined
      const renewal = storedRenewal && effectiveStatus !== storedRenewal.status
        ? { ...storedRenewal, status: effectiveStatus as RenewalStatus }
        : storedRenewal
      const contractEnd = annualContractDate(renewal)
      const sendDue = renewalSendDate(contractEnd)
      const reviewDue = renewalOfficeReviewDate(contractEnd)
      const responseDue = renewalResponseDueDate(contractEnd)
      const responseDaysRemaining = renewalResponseDaysRemaining(contractEnd, today)
      const openingDate = shiftDate(contractEnd, 0, 1)
      const confirmedOpening = renewal?.status === 'Camper Leaving' || renewal?.status === 'Campground Not Renewing'
      const campgroundDecision = renewal?.status === 'Campground Not Renewing'
      const camperDeclined = renewal?.status === 'Camper Leaving'
      const approvedToSend = renewal?.status === 'Not Started' && Boolean(renewal?.auto_send_approved)
      const nonRenewalLetterDue = campgroundDecision && !renewal?.renewal_sent_at && !!sendDue && sendDue <= today
      const nonRenewalNeedsApproval = nonRenewalLetterDue && Boolean(renewal?.review_notified_at)
      const needsReview = renewal?.status === 'Not Started' && !renewal?.renewal_sent_at && !approvedToSend && !!reviewDue && reviewDue <= today
      const safe = renewal?.status === 'Renewing' || (renewal?.status === 'Not Started' && !needsReview)
      const responseOverdue = renewal?.status === 'Awaiting Response' && !!responseDue && responseDue < today
      const sendOverdue = approvedToSend && !renewal?.renewal_sent_at && !!sendDue && sendDue <= today
      const sendSoon = approvedToSend && !renewal?.renewal_sent_at && !!sendDue && sendDue > today && sendDue <= shiftDate(today, 1)
      const needsSetup = !contractEnd
      const automationError = Boolean(renewal?.automation_error)
      const needsAction = needsSetup || needsReview || sendOverdue || sendSoon || responseOverdue || automationError || nonRenewalLetterDue
      let priority = 6
      if (automationError || nonRenewalNeedsApproval) priority = 0
      else if (responseOverdue) priority = 0
      else if (needsReview) priority = 1
      else if (sendOverdue) priority = 2
      else if (sendSoon) priority = 3
      else if (needsSetup) priority = 3
      else if (renewal?.status === 'Awaiting Response') priority = 4
      else if (confirmedOpening) priority = 5
      return { camper, renewal, contractEnd, sendDue, reviewDue, responseDue, responseDaysRemaining, openingDate, confirmedOpening, campgroundDecision, camperDeclined, approvedToSend, nonRenewalLetterDue, nonRenewalNeedsApproval, needsReview, safe, responseOverdue, sendOverdue, sendSoon, needsSetup, automationError, needsAction, priority }
    }).sort((a, b) => a.priority - b.priority || (a.contractEnd || '9999').localeCompare(b.contractEnd || '9999') || String(a.camper.lot_number || '').localeCompare(String(b.camper.lot_number || ''), undefined, { numeric: true }))
  }, [campers, renewals, renewalDocuments])

  const visibleRows = rows.filter((row) => {
    if (view === 'Action' && !row.needsAction && row.renewal?.status !== 'Awaiting Response') return false
    if (view === 'Openings' && !row.confirmedOpening && !row.responseOverdue) return false
    if (view === 'Setup' && !row.needsSetup) return false
    if (view === 'ToSend' && (!row.approvedToSend || row.renewal?.renewal_sent_at || row.campgroundDecision)) return false
    if (view === 'Sent' && (!row.renewal?.renewal_sent_at || row.campgroundDecision)) return false
    const needle = search.trim().toLowerCase()
    return !needle || `${camperName(row.camper)} ${row.camper.lot_number || ''} ${row.renewal?.status || ''}`.toLowerCase().includes(needle)
  })

  const confirmedOpenings = rows.filter((row) => row.confirmedOpening)
  const overdueResponses = rows.filter((row) => row.responseOverdue)
  const awaiting = rows.filter((row) => row.renewal?.status === 'Awaiting Response')
  const sendSoon = rows.filter((row) => row.sendOverdue || row.sendSoon)
  const reviewNeeded = rows.filter((row) => row.needsReview)
  const safeRows = rows.filter((row) => row.safe || row.approvedToSend)
  const needsSetup = rows.filter((row) => row.needsSetup)
  const renewalsToSend = rows.filter((row) => row.approvedToSend && !row.renewal?.renewal_sent_at && !row.campgroundDecision)
  const renewalsSent = rows.filter((row) => row.renewal?.renewal_sent_at && !row.campgroundDecision)
  const selectedRow = rows.find((row) => row.camper.id === selectedSiteId)
  const selectedRenewalDocument = renewalDocuments.find((document) => document.id === selectedRow?.renewal?.renewal_document_id)
  const selectedRenewing = selectedRow?.renewal?.status === 'Renewing'
  const selectedApprovedToSend = Boolean(selectedRow?.approvedToSend)
  const selectedCamperDeclined = Boolean(selectedRow?.renewal?.status === 'Camper Leaving')
  const selectedCampgroundDeclined = Boolean(selectedRow?.renewal?.status === 'Campground Not Renewing')
  const selectedDelivered = Boolean(selectedRow?.renewal?.renewal_sent_at)
  const selectedDecisionLocked = selectedRenewing || selectedCamperDeclined || selectedDelivered
  const selectedDraft = selectedRow ? (drafts[selectedRow.camper.id] || draftFrom(selectedRow.renewal)) : null

  const timeline = useMemo(() => {
    const events: Record<string, { send: number; response: number; opening: number }> = {}
    const currentMonth = todayISO().slice(0, 7)
    rows.forEach((row) => {
      const add = (date: string, key: 'send' | 'response' | 'opening') => {
        if (!date) return
        const month = date.slice(0, 7)
        events[month] ||= { send: 0, response: 0, opening: 0 }
        events[month][key] += 1
      }
      if (!row.renewal?.renewal_sent_at) add(row.sendDue, 'send')
      if (row.renewal?.status === 'Awaiting Response') add(row.responseDue, 'response')
      if (row.confirmedOpening) add(row.openingDate, 'opening')
    })
    return Object.entries(events).filter(([month]) => month >= currentMonth).sort(([a], [b]) => a.localeCompare(b)).slice(0, 12)
  }, [rows])

  if (loadError) {
    return <main className="portal-loading" role="alert"><AlertTriangle aria-hidden="true" /><h1>Renewals are temporarily unavailable</h1><p>{loadError}</p><button type="button" className="portal-loading-retry" onClick={loadPage}>Try again</button></main>
  }

  return (
    <main className="renewal-page">
      <style>{`
        .renewal-page{display:grid;gap:18px;color:#263b2e}.renewal-hero{display:grid;grid-template-columns:1fr auto;gap:24px;align-items:end;padding:30px;border-radius:28px;background:radial-gradient(circle at 85% 12%,rgba(236,199,111,.3),transparent 28%),linear-gradient(135deg,#173722,#386747);color:#fff;box-shadow:0 22px 56px rgba(34,54,38,.16)}.renewal-eyebrow{display:inline-flex;align-items:center;gap:7px;color:#efd288;font-size:10px;font-weight:900;letter-spacing:.14em;text-transform:uppercase}.renewal-hero h1{margin:9px 0 0;color:#fff;font:500 clamp(36px,5vw,58px)/1.02 Georgia,serif}.renewal-hero p{max-width:760px;margin:12px 0 0;color:rgba(255,255,255,.84);line-height:1.55}.renewal-hero-actions{display:grid;gap:8px;justify-items:stretch}.renewal-hero a,.renewal-hero-actions button{display:inline-flex!important;align-items:center;justify-content:center;gap:8px;padding:12px 15px!important;border:1px solid rgba(255,255,255,.28)!important;border-radius:999px!important;background:#fff!important;color:#285237!important;font-size:12px!important;font-weight:900!important;text-decoration:none;box-shadow:none!important}.renewal-hero-actions button{background:rgba(255,255,255,.12)!important;color:#fff!important}.renewal-hero-actions button.confirm{background:#efd288!important;color:#24442d!important}.renewal-hero-actions button:disabled{opacity:.62}
        .renewal-feedback{margin:0;padding:12px 15px;border-radius:13px;background:#eef5eb;color:#315f3d;font-size:12px;font-weight:800}.renewal-summary{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.renewal-summary button{display:grid;gap:5px;padding:18px!important;border:1px solid #deddd4!important;border-radius:18px!important;background:#fff!important;color:#263b2e!important;text-align:left!important;box-shadow:0 10px 24px rgba(34,54,38,.05)}.renewal-summary button.selected{border-color:#315f3d!important;box-shadow:0 0 0 2px rgba(49,95,61,.12)}.renewal-summary button.delivery{border-color:#b9d0d6!important;background:#f3f8f9!important}.renewal-summary button.delivery.sent{border-color:#bfd5c3!important;background:#f0f7ef!important}.renewal-summary span{color:#7b715c;font-size:10px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}.renewal-summary strong{font:600 30px Georgia,serif}.renewal-summary small{color:#6d786f;font-size:11px}
        .renewal-forecast-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:18px}.renewal-panel{padding:21px;border:1px solid #deddd4;border-radius:22px;background:#fff;box-shadow:0 12px 30px rgba(34,54,38,.06)}.renewal-panel-head{display:flex;align-items:start;justify-content:space-between;gap:14px}.renewal-panel h2{margin:6px 0 4px;font:500 27px Georgia,serif}.renewal-panel-head p{margin:0;color:#6d786f;font-size:12px;line-height:1.45}.opening-list,.timeline-list{display:grid;gap:8px;margin-top:16px}.opening-row{display:grid;grid-template-columns:auto 1fr auto;gap:11px;align-items:center;padding:12px;border-radius:14px;background:#f6f8f4}.opening-row.possible{background:#fff6eb}.opening-row>span{display:grid;place-items:center;width:37px;height:37px;border-radius:12px;background:#dcebdd;color:#315f3d}.opening-row.possible>span{background:#f5dfba;color:#8a5d1e}.opening-row strong{display:block;font-size:13px}.opening-row small{display:block;margin-top:3px;color:#758078;font-size:10px}.opening-row em{color:#315f3d;font-size:10px;font-style:normal;font-weight:900;text-align:right}.renewal-empty{padding:22px;text-align:center;color:#718078}.renewal-empty strong{display:block;margin-top:7px;color:#315f3d}.timeline-row{display:grid;grid-template-columns:1fr repeat(3,auto);gap:9px;align-items:center;padding:10px 0;border-bottom:1px solid #ecebe5}.timeline-row:last-child{border:0}.timeline-row strong{font-size:12px}.timeline-row span{padding:5px 7px;border-radius:999px;background:#f2f5f0;color:#45634c;font-size:9px;font-weight:900}.timeline-key{display:flex;flex-wrap:wrap;gap:12px;margin-top:12px;color:#758078;font-size:10px}
        .renewal-roster{padding:22px;border:1px solid #deddd4;border-radius:24px;background:#fff;box-shadow:0 12px 30px rgba(34,54,38,.06)}.renewal-roster-head{display:flex;align-items:end;justify-content:space-between;gap:15px}.renewal-roster h2{margin:6px 0 4px;font:500 30px Georgia,serif}.renewal-roster-head p{margin:0;color:#6d786f;font-size:12px}.renewal-tools{display:flex;gap:8px}.renewal-search{display:flex;align-items:center;gap:7px;padding:0 11px;border:1px solid #d8ddd5;border-radius:12px;background:#fafbf9}.renewal-search input{min-width:190px;border:0!important;background:transparent!important;box-shadow:none!important}.renewal-tools button{background:#315f3d!important;color:#fff!important}.renewal-list{display:grid;gap:9px;margin-top:17px}.renewal-row{border:1px solid #e2e2da;border-radius:17px;overflow:hidden;background:#fbfcfa}.renewal-row.attention{border-color:#e8c888;background:#fffaf1}.renewal-row.opening{border-color:#bad5b8;background:#f5faf3}.renewal-row-main{display:grid;grid-template-columns:minmax(180px,1.2fr) repeat(3,minmax(120px,.8fr)) auto;gap:12px;align-items:center;padding:15px}.renewal-person small,.renewal-deadline small{display:block;color:#8a7449;font-size:9px;font-weight:900;letter-spacing:.07em;text-transform:uppercase}.renewal-person strong,.renewal-deadline strong{display:block;margin-top:4px;font-size:13px}.renewal-deadline em{display:block;margin-top:4px;color:#315f3d;font-size:10px;font-style:normal;font-weight:900}.renewal-deadline em.overdue{color:#a8443e}.renewal-status{justify-self:start;padding:7px 9px;border-radius:999px;background:#e9eee7;color:#46604b;font-size:9px;font-weight:900;text-transform:uppercase}.renewal-status.leaving{background:#f6dfc6;color:#875321}.renewal-row-main>button{display:inline-flex!important;align-items:center;gap:6px;background:transparent!important;color:#315f3d!important;box-shadow:none!important}.renewal-edit{display:grid;grid-template-columns:repeat(4,1fr);gap:11px;padding:16px;border-top:1px solid #e2e2da;background:#fff}.renewal-edit label{display:grid;gap:6px;color:#526158;font-size:9px;font-weight:900;letter-spacing:.06em;text-transform:uppercase}.renewal-edit input,.renewal-edit select,.renewal-edit textarea{width:100%;border:1px solid #d8ddd5!important;border-radius:11px!important;background:#fbfcfa!important;color:#263b2e!important;box-shadow:none!important}.renewal-edit .notes{grid-column:1/-1}.renewal-edit textarea{min-height:72px;resize:vertical}.renewal-edit-dates{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;padding:10px 12px;border-radius:12px;background:#f2f6ef;color:#58705e;font-size:10px}.renewal-edit-actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px}.renewal-edit-actions button{display:inline-flex!important;align-items:center;gap:7px}.renewal-edit-actions .mark-sent{background:#fff!important;color:#315f3d!important}.renewal-edit-actions .save{background:#315f3d!important;color:#fff!important}.renewal-none{padding:36px;text-align:center;color:#718078}.renewal-none strong{display:block;margin-top:8px;color:#315f3d}
        @media(max-width:1050px){.renewal-summary{grid-template-columns:repeat(2,1fr)}.renewal-forecast-grid{grid-template-columns:1fr}.renewal-row-main{grid-template-columns:minmax(180px,1.2fr) repeat(2,minmax(120px,.8fr)) auto}.renewal-row-main .contract-col{display:none}.renewal-edit{grid-template-columns:repeat(2,1fr)}}@media(max-width:680px){.renewal-hero{grid-template-columns:1fr;padding:24px 20px}.renewal-hero a{justify-self:start}.renewal-summary{gap:8px}.renewal-summary button{padding:14px!important}.renewal-summary strong{font-size:25px}.renewal-panel,.renewal-roster{padding:17px}.renewal-roster-head{align-items:stretch;flex-direction:column}.renewal-tools{display:grid;grid-template-columns:1fr auto}.renewal-search input{min-width:0;width:100%}.renewal-row-main{grid-template-columns:1fr auto;gap:9px}.renewal-row-main .renewal-deadline,.renewal-row-main .renewal-status{grid-column:1}.renewal-row-main>button{grid-column:2;grid-row:1/4}.renewal-edit{grid-template-columns:1fr}.renewal-edit .notes{grid-column:auto}.renewal-edit-actions{align-items:stretch;flex-direction:column}.renewal-edit-actions button{justify-content:center}.opening-row{grid-template-columns:auto 1fr}.opening-row em{grid-column:2;text-align:left}.timeline-row{grid-template-columns:1fr;gap:5px}.timeline-row span{justify-self:start}}
        .renewal-board{padding:20px;border:1px solid #deddd4;border-radius:22px;background:#fff;box-shadow:0 12px 30px rgba(34,54,38,.06)}.renewal-board-head{display:flex;align-items:end;justify-content:space-between;gap:12px;margin-bottom:13px}.renewal-board-head h2{margin:5px 0 0;font:500 28px Georgia,serif}.renewal-board-head p{margin:0;color:#6d786f;font-size:11px}.renewal-board-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.renewal-bucket{min-height:115px;padding:13px;border-radius:16px}.renewal-bucket.green{background:#eaf4e8;color:#285437}.renewal-bucket.gold{background:#fff3d7;color:#7b5717}.renewal-bucket.blue{background:#eaf1f3;color:#305b67}.renewal-bucket.red{background:#fae6e2;color:#913e37}.renewal-bucket>strong{display:block;font-size:12px}.renewal-bucket>small{display:block;margin-top:3px;opacity:.76;font-size:9px}.renewal-lot-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:10px}.renewal-lot-chips button,.renewal-lot-chips span{display:inline-flex!important;min-height:0!important;padding:5px 7px!important;border:0!important;border-radius:999px!important;background:rgba(255,255,255,.76)!important;color:inherit!important;font-size:9px!important;font-weight:900!important;box-shadow:none!important}.renewal-row{border-color:#cfe0cd;background:#f1f8ef}.renewal-row.attention{border-color:#e8c888;background:#fff7e5}.renewal-row.opening{border-color:#e4aaa3;background:#fff0ed}.renewal-row.awaiting{border-color:#b9d0d6;background:#f0f6f7}.renewal-status{background:#d9ead6;color:#315f3d}.renewal-status.leaving{background:#f4cfc9;color:#913e37}.renewal-status.review{background:#f4dfac;color:#7b5717}.renewal-approval{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px;border-radius:14px;background:#fff7df}.renewal-approval strong{display:block;font-size:12px}.renewal-approval small{display:block;margin-top:3px;color:#756b55;font-size:10px}.renewal-approval div:last-child{display:flex;gap:8px}.renewal-approval .yes{background:#315f3d!important;color:#fff!important}.renewal-approval .no{background:#a8443e!important;color:#fff!important}
        .nonrenewal-letter{grid-column:1/-1;display:grid;gap:12px;padding:17px;border:1px solid #e2b9b2;border-radius:16px;background:#fff6f3}.nonrenewal-letter-head{display:flex;align-items:start;justify-content:space-between;gap:12px}.nonrenewal-letter-head strong{display:block;color:#873d36;font-size:13px}.nonrenewal-letter-head small{display:block;margin-top:4px;color:#756b67;font-size:10px;line-height:1.45}.nonrenewal-letter-head span{flex:0 0 auto;padding:6px 8px;border-radius:999px;background:#f3d2cc;color:#8e4038;font-size:8px;font-weight:900;text-transform:uppercase}.nonrenewal-letter-preview{padding:16px;border:1px solid #e6ddd7;border-radius:13px;background:#fff;color:#38473e}.nonrenewal-letter-preview p{margin:0 0 10px;font-family:Georgia,serif;font-size:12px;line-height:1.58}.nonrenewal-letter-preview p:last-child{margin-bottom:0;white-space:pre-line}.nonrenewal-letter-actions{display:flex;align-items:center;justify-content:space-between;gap:12px}.nonrenewal-letter-actions small{color:#796f69;font-size:10px;line-height:1.45}.nonrenewal-letter-actions button{flex:0 0 auto;background:#9b4039!important;color:#fff!important}.nonrenewal-letter-sent{padding:10px 12px;border-radius:11px;background:#eaf3e7;color:#315f3d;font-size:11px;font-weight:800}
        @media(max-width:1050px){.renewal-board-grid{grid-template-columns:repeat(2,1fr)}}@media(max-width:680px){.renewal-board-grid{grid-template-columns:1fr 1fr}.renewal-board{padding:15px}.renewal-board-head{align-items:start;flex-direction:column}.renewal-approval,.nonrenewal-letter-head,.nonrenewal-letter-actions{align-items:stretch;flex-direction:column}.renewal-approval div:last-child{display:grid;grid-template-columns:1fr 1fr}.nonrenewal-letter-actions button{width:100%}}
        .renewal-hero h1{color:#fff!important}
        .renewal-edit-actions .previous-system{border:1px solid #b7ceb8!important;background:#eef5eb!important;color:#315f3d!important}
        .renewal-annual-help{grid-column:1/-1;display:flex;gap:7px;padding:12px 13px;border-radius:12px;background:#eef5ec;color:#49624f;font-size:11px}.renewal-annual-help strong{white-space:nowrap}.renewal-document-record{grid-column:1/-1;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:14px;border:1px solid #c8d9dd;border-radius:14px;background:#f1f7f8}.renewal-document-record>span{display:grid;width:38px;height:38px;place-items:center;border-radius:11px;background:#dcebee;color:#356574}.renewal-document-record small{color:#56747b;font-size:8px;font-weight:900;letter-spacing:.1em}.renewal-document-record strong{display:block;margin-top:3px;font-size:13px}.renewal-document-record p{margin:4px 0 0;color:#60726d;font-size:10px;line-height:1.4}.renewal-document-record em{display:block;margin-top:5px;color:#397047;font-size:9px;font-style:normal;font-weight:900}.renewal-document-record>a{display:inline-flex;align-items:center;gap:6px;min-height:38px;padding:0 11px;border-radius:999px;background:#315f3d;color:#fff;font-size:10px;font-weight:900;text-decoration:none;white-space:nowrap}.renewal-document-record.signed{border-color:#bdd4bd;background:#edf7ed}.renewal-document-record.signed>span{background:#dcebdd;color:#397047}.renewal-document-record.declined{border-color:#e7bbb4;background:#fff0ed}.renewal-board{order:-1}
        .site-history-overlay{position:fixed;inset:0;z-index:1200;display:flex;height:100dvh;max-height:100dvh;justify-content:flex-end;overflow:hidden}.site-history-backdrop{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;border:0!important;border-radius:0!important;background:rgba(10,30,18,.52)!important;box-shadow:none!important;backdrop-filter:blur(4px)}.site-history-panel{position:relative;width:min(720px,calc(100vw - 40px));height:100dvh;max-height:100dvh;overflow-x:hidden;overflow-y:scroll;overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch;background:#f4f5ef;box-shadow:-24px 0 65px rgba(16,42,25,.24);animation:siteHistoryIn .2s ease-out}.site-history-header{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:18px;padding:22px 24px;border-bottom:1px solid #dce1d8;background:rgba(248,249,245,.96);backdrop-filter:blur(16px)}.site-history-header small{display:block;color:#9a762c;font-size:9px;font-weight:900;letter-spacing:.14em}.site-history-header h2{margin:5px 0 0;font:500 29px Georgia,serif}.site-history-header p{margin:4px 0 0;color:#68736b;font-size:11px}.site-history-close{display:grid!important;place-items:center!important;flex:0 0 42px!important;width:42px!important;height:42px!important;padding:0!important;border:1px solid #d6ddd3!important;border-radius:50%!important;background:#fff!important;color:#294632!important;box-shadow:none!important}.site-history-content{display:grid;gap:15px;padding:20px 24px calc(30px + env(safe-area-inset-bottom))}.site-history-loading{display:grid;place-items:center;min-height:360px;text-align:center;color:#607066}.site-history-loading svg{animation:siteHistorySpin 1s linear infinite}.site-history-loading strong{display:block;margin-top:12px}.site-history-error{padding:18px;border:1px solid #edc7bd;border-radius:16px;background:#fff1ed;color:#873e35}.site-history-error button{display:block!important;margin-top:12px!important;background:#315f3d!important;color:#fff!important}.site-history-summary{display:grid;grid-template-columns:repeat(5,1fr);gap:9px}.site-history-stat{padding:14px;border:1px solid #dde1d8;border-radius:15px;background:#fff}.site-history-stat span{display:flex;align-items:center;gap:6px;color:#7b806f;font-size:9px;font-weight:900;text-transform:uppercase}.site-history-stat strong{display:block;margin-top:7px;color:#294632;font:600 23px Georgia,serif}.site-history-stat small{display:block;margin-top:4px;color:#748078;font-size:8px;line-height:1.3}.site-history-stat.warning{border-color:#edd4a1;background:#fff8e8}.site-history-stat.alert{border-color:#e9bbb4;background:#fff1ee}.site-history-usage-callout{display:grid;grid-template-columns:auto 1fr;gap:10px;align-items:start;padding:12px;border:1px solid #d8dfd5;border-radius:13px;background:#f5f8f3;color:#36533e}.site-history-usage-callout.warning{border-color:#e6c886;background:#fff7e2;color:#785718}.site-history-usage-callout.alert{border-color:#e1afa7;background:#fff0ed;color:#8d3931}.site-history-usage-callout strong{display:block;font-size:11px}.site-history-usage-callout p{margin:3px 0 0;font-size:9px;line-height:1.45}.site-history-rent-repair{display:grid;grid-template-columns:minmax(180px,1fr) auto;gap:9px;align-items:end;padding:13px;border:1px solid #d7dfd4;border-radius:15px;background:#fff}.site-history-rent-repair label{display:grid;gap:5px;color:#657269;font-size:9px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}.site-history-rent-repair input{width:100%;min-height:40px;border:1px solid #d4dcd1!important;border-radius:11px!important;background:#fbfcfa!important;color:#294632!important}.site-history-rent-repair button{min-height:40px!important;background:#315f3d!important;color:#fff!important}.site-history-actions{display:flex;flex-wrap:wrap;gap:8px}.site-history-actions button,.site-history-actions a{display:inline-flex!important;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:10px 13px!important;border:1px solid #d4dcd1!important;border-radius:999px!important;background:#fff!important;color:#315f3d!important;font-size:11px!important;font-weight:900!important;text-decoration:none;box-shadow:none!important}.site-history-actions button:first-child{border-color:#315f3d!important;background:#315f3d!important;color:#fff!important}.site-history-tabs{display:grid;grid-template-columns:1fr 1fr;gap:7px;padding:5px;border:1px solid #dce1d8;border-radius:14px;background:#e9ede6}.site-history-tabs button{display:flex!important;align-items:center;justify-content:center;gap:7px;padding:10px!important;border:0!important;border-radius:10px!important;background:transparent!important;color:#5e6d63!important;font-size:11px!important;box-shadow:none!important}.site-history-tabs button.active{background:#fff!important;color:#315f3d!important;box-shadow:0 5px 14px rgba(35,59,41,.08)!important}.site-history-list{display:grid;gap:9px}.site-history-list-head{display:flex;align-items:end;justify-content:space-between;gap:10px;padding:5px 2px}.site-history-list-head h3{margin:0;font:500 22px Georgia,serif}.site-history-list-head span{color:#7b806f;font-size:10px}.site-history-item{padding:15px;border:1px solid #dde1d8;border-radius:16px;background:#fff}.site-history-item-top{display:flex;align-items:start;justify-content:space-between;gap:12px}.site-history-item strong{font-size:12px}.site-history-item p{margin:8px 0 0;color:#647067;font-size:11px;line-height:1.45}.site-history-item small{display:block;margin-top:8px;color:#899088;font-size:9px}.site-history-badge{flex:0 0 auto;padding:5px 8px;border-radius:999px;background:#eaf2e8;color:#376143;font-size:8px;font-weight:900;text-transform:uppercase}.site-history-badge.open,.site-history-badge.late{background:#fae2dd;color:#933e35}.site-history-badge.review{background:#fff0cb;color:#835b16}.site-history-payment{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center}.site-history-payment-amount{text-align:right}.site-history-payment-amount strong{display:block;font:600 18px Georgia,serif}.site-history-payment-amount small{margin-top:3px}.site-history-empty{padding:34px 18px;border:1px dashed #cfd8cc;border-radius:17px;background:rgba(255,255,255,.55);color:#718078;text-align:center}.site-history-empty strong{display:block;margin-top:8px;color:#315f3d}.site-history-footnote{margin:0;color:#7e877f;font-size:9px;line-height:1.5}@keyframes siteHistoryIn{from{transform:translateX(24px);opacity:.55}to{transform:translateX(0);opacity:1}}@keyframes siteHistorySpin{to{transform:rotate(360deg)}}
        .site-history-overlay{z-index:2147483000;width:100vw;isolation:isolate}.site-history-panel{display:flex;flex-direction:column;overflow:hidden}.site-history-header{position:relative;flex:0 0 auto}.site-history-scroll{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;-webkit-overflow-scrolling:touch}
        .site-renewal-decision{padding:15px;border:1px solid #d7ddd3;border-radius:17px;background:#fff}.site-renewal-decision-head strong{font-size:13px}.site-renewal-decision-head small{display:block;margin-top:4px;color:#748078;font-size:10px;line-height:1.4}.site-renewal-review-fields{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:12px}.site-renewal-review-fields label{display:grid;gap:5px;color:#657269;font-size:9px;font-weight:900;letter-spacing:.06em;text-transform:uppercase}.site-renewal-review-fields input,.site-renewal-review-fields select{width:100%;min-height:42px;border:1px solid #d4dcd1!important;border-radius:11px!important;background:#fbfcfa!important;color:#294632!important;box-shadow:none!important}.site-renewal-decision-buttons{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:12px}.site-renewal-decision-buttons button{display:flex!important;align-items:center!important;justify-content:center!important;gap:7px!important;min-height:48px!important;padding:11px!important;border-radius:13px!important;font-size:11px!important;font-weight:900!important;box-shadow:none!important}.site-renewal-decision-buttons .renew{border:1px solid #315f3d!important;background:#315f3d!important;color:#fff!important}.site-renewal-decision-buttons .do-not-renew{border:1px solid #a8443e!important;background:#a8443e!important;color:#fff!important}.site-renewal-decision-buttons button.selected{box-shadow:0 0 0 3px rgba(230,191,102,.5)!important}.site-renewal-decision-buttons button:disabled{opacity:.72!important}.site-renewal-clear{display:block!important;margin:10px auto 0!important;padding:4px 7px!important;border:0!important;background:transparent!important;color:#69756d!important;font-size:9px!important;text-decoration:underline!important;box-shadow:none!important}.site-decision-message{margin:10px 0 0;padding:9px 11px;border-radius:10px;background:#eef4eb;color:#315f3d;font-size:10px;font-weight:800}
        @media(max-width:680px){.renewal-hero{display:none}.renewal-summary{grid-template-columns:1fr 1fr}.renewal-board{padding:14px}.renewal-board-grid{grid-template-columns:1fr}.renewal-bucket{min-height:0}.renewal-annual-help{align-items:flex-start;flex-direction:column}.renewal-document-record{grid-template-columns:auto 1fr}.renewal-document-record>a{grid-column:1/-1;justify-content:center}.renewal-edit-actions .mark-sent{display:none!important}}
        @media(max-width:680px){.site-history-panel{width:100vw;max-width:none;border-radius:0}.site-history-header{padding:calc(17px + env(safe-area-inset-top)) 16px 17px}.site-history-header h2{font-size:25px}.site-history-content{padding:15px 14px calc(24px + env(safe-area-inset-bottom))}.site-history-summary{grid-template-columns:1fr 1fr}.site-history-rent-repair{grid-template-columns:1fr}.site-history-rent-repair button{width:100%}.site-history-actions{display:grid;grid-template-columns:1fr 1fr}.site-history-actions>*{width:100%}.site-history-payment{align-items:start}.site-history-payment-amount strong{font-size:16px}}
      `}</style>

      <section className="renewal-hero">
        <div><span className="renewal-eyebrow"><CalendarClock size={17} /> SEASON PLANNING</span><h1>Know which sites may open next.</h1><p>Contract dates repeat yearly. The renewal form goes into the camper portal four months before the lease expires, and the signed form or decision is due three months before expiration.</p></div>
        <div className="renewal-hero-actions"><a href="/admin/waitlist"><BookOpen size={16} /> Open waitlist <ArrowRight size={15} /></a><button type="button" className={Number(rentDuePreviewCount || 0) > 0 ? 'confirm' : ''} onClick={alignOpenRentDueDates} disabled={rentDuePolicyWorking}><ReceiptText size={16} /> {rentDuePolicyWorking ? 'Checking rent…' : Number(rentDuePreviewCount || 0) > 0 ? `Apply to ${rentDuePreviewCount} invoices` : 'Align rent due dates'}</button></div>
      </section>

      {feedback && <p className="renewal-feedback">{feedback}</p>}

      <section className="renewal-summary" aria-label="Renewal overview">
        <button type="button" className={`delivery${view === 'ToSend' ? ' selected' : ''}`} onClick={() => setView('ToSend')}><span>Renewals to be sent</span><strong>{renewalsToSend.length}</strong><small>Approved and scheduled</small></button>
        <button type="button" className={`delivery sent${view === 'Sent' ? ' selected' : ''}`} onClick={() => setView('Sent')}><span>Renewals sent</span><strong>{renewalsSent.length}</strong><small>Delivered to camper portals</small></button>
        <button type="button" className={view === 'Setup' ? 'selected' : ''} onClick={() => setView('Setup')}><span>Needs contract dates</span><strong>{needsSetup.length}</strong><small>Enter these once to begin</small></button>
        <button type="button" className={view === 'Action' ? 'selected' : ''} onClick={() => setView('Action')}><span>Needs your review</span><strong>{reviewNeeded.length}</strong><small>Held until you choose yes or no</small></button>
        <button type="button" className={view === 'Action' ? 'selected' : ''} onClick={() => setView('Action')}><span>Awaiting answers</span><strong>{awaiting.length}</strong><small>{overdueResponses.length} past response deadline</small></button>
        <button type="button" className={view === 'Openings' ? 'selected' : ''} onClick={() => setView('Openings')}><span>Confirmed openings</span><strong>{confirmedOpenings.length}</strong><small>Safe to begin filling</small></button>
      </section>

      <section className="renewal-board">
        <div className="renewal-board-head"><div><span className="renewal-eyebrow"><CalendarCheck size={15} /> QUICK SITE CALENDAR</span><h2>See every renewal position at a glance.</h2></div><p>Green is safe · Gold needs you · Blue awaits camper · Red is opening</p></div>
        <div className="renewal-board-grid">
          <div className="renewal-bucket green"><strong>Green · Safe / renewing</strong><small>Not near renewal, approved, or renewing</small><div className="renewal-lot-chips">{safeRows.map((row) => <button key={row.camper.id} type="button" onClick={() => openSiteHistory(row.camper)} aria-label={`Open Lot ${row.camper.lot_number || 'unassigned'} history`}>Lot {row.camper.lot_number || '—'}</button>)}{!safeRows.length && <span>None</span>}</div></div>
          <div className="renewal-bucket gold"><strong>Gold · Review now</strong><small>Choose yes or no before anything sends</small><div className="renewal-lot-chips">{reviewNeeded.map((row) => <button key={row.camper.id} type="button" onClick={() => openSiteHistory(row.camper)} aria-label={`Open Lot ${row.camper.lot_number || 'unassigned'} history`}>Lot {row.camper.lot_number || '—'}</button>)}{!reviewNeeded.length && <span>None</span>}</div></div>
          <div className="renewal-bucket blue"><strong>Blue · Waiting on camper</strong><small>Renewal delivered, but not signed or declined yet</small><div className="renewal-lot-chips">{awaiting.map((row) => <button key={row.camper.id} type="button" onClick={() => openSiteHistory(row.camper)} aria-label={`Open Lot ${row.camper.lot_number || 'unassigned'} history`}>Lot {row.camper.lot_number || '—'} · {renewalResponseCountdownLabel(row.responseDaysRemaining)}</button>)}{!awaiting.length && <span>None</span>}</div></div>
          <div className="renewal-bucket red"><strong>Red · Site opening</strong><small>Camper declined or campground decision—shown separately in each record</small><div className="renewal-lot-chips">{confirmedOpenings.map((row) => <button key={row.camper.id} type="button" onClick={() => openSiteHistory(row.camper)} aria-label={`Open Lot ${row.camper.lot_number || 'unassigned'} history`}>Lot {row.camper.lot_number || '—'}</button>)}{!confirmedOpenings.length && <span>None</span>}</div></div>
        </div>
      </section>

      <div className="renewal-forecast-grid">
        <section className="renewal-panel">
          <div className="renewal-panel-head"><div><span className="renewal-eyebrow"><DoorOpen size={15} /> OPENING FORECAST</span><h2>Sites to plan for</h2><p>Confirmed openings are kept separate from overdue answers.</p></div></div>
          <div className="opening-list">
            {confirmedOpenings.slice(0, 6).map((row) => <div className="opening-row" key={row.camper.id}><span><DoorOpen size={18} /></span><div><strong>Lot {row.camper.lot_number || '—'} · {camperName(row.camper)}</strong><small>{row.renewal?.status ? statusLabels[row.renewal.status] : 'Decision not recorded'}</small></div><em>Opens {formatDate(row.openingDate)}</em></div>)}
            {overdueResponses.slice(0, 4).map((row) => <div className="opening-row possible" key={row.camper.id}><span><AlertTriangle size={18} /></span><div><strong>Lot {row.camper.lot_number || '—'} · {camperName(row.camper)}</strong><small>Answer is overdue—not a confirmed opening</small></div><em>Due {formatDate(row.responseDue)}</em></div>)}
            {!confirmedOpenings.length && !overdueResponses.length && <div className="renewal-empty"><Sparkles size={28} /><strong>No projected openings yet.</strong><small>Decisions and overdue replies will appear here.</small></div>}
          </div>
        </section>

        <section className="renewal-panel">
          <div className="renewal-panel-head"><div><span className="renewal-eyebrow"><CalendarCheck size={15} /> FUTURE SCHEDULE</span><h2>What is coming up</h2><p>This is a calendar preview—not an urgent list. Only gold items need your attention.</p></div></div>
          <div className="timeline-list">
            {timeline.map(([month, counts]) => <div className="timeline-row" key={month}><strong>{monthLabel(month)}</strong><span>{counts.send} scheduled</span><span>{counts.response} replies due</span><span>{counts.opening} opening</span></div>)}
            {!timeline.length && <div className="renewal-empty"><CalendarClock size={28} /><strong>Add contract dates to build the calendar.</strong></div>}
          </div>
          <div className="timeline-key"><span>Scheduled = renewal date coming later</span><span>Gold = needs your decision now</span></div>
        </section>
      </div>

      <section className="renewal-roster">
        <div className="renewal-roster-head">
          <div><span className="renewal-eyebrow"><Clock3 size={15} /> RENEWAL ROSTER</span><h2>{view === 'ToSend' ? 'Renewals to be sent' : view === 'Sent' ? 'Renewals sent' : view === 'Setup' ? 'Campers needing dates' : view === 'Openings' ? 'Opening forecast details' : view === 'All' ? 'All seasonal campers' : 'Decisions needing attention'}</h2><p>{view === 'ToSend' ? 'These renewals are approved and waiting for their scheduled send date.' : view === 'Sent' ? 'These renewals were delivered to the camper portal. Signed and awaiting-response records stay visible here.' : 'Automatic renewals are protected against duplicates. You can still update any decision manually.'}</p></div>
          <div className="renewal-tools"><label className="renewal-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search lot or camper" /></label><button type="button" onClick={() => setView(view === 'All' ? 'Action' : 'All')}>{view === 'All' ? 'Priority view' : 'View all'}</button></div>
        </div>

        <div className="renewal-list">
          {visibleRows.map((row) => {
            const draft = drafts[row.camper.id] || draftFrom(row.renewal)
            const signatureExempt = isDocumentDeliveryExcluded(row.camper, policies)
            const renewalDocument = renewalDocuments.find((document) => document.id === row.renewal?.renewal_document_id)
            const signedRenewalOnFile = renewalDocuments.find((document) => document.camper_id === row.camper.id
              && hasSecureRenewalSignature(document)
              && /renewal/i.test(`${document.document_name || ''} ${document.document_type || ''}`)
              && (!String(row.contractEnd || '').slice(0, 4) || `${document.document_name || ''} ${document.document_type || ''}`.includes(String(row.contractEnd).slice(0, 4))))
            const annualPreview = nextAnnualDate(draft.annual_month, draft.annual_day)
            const isExpanded = expanded === row.camper.id
            const attention = row.responseOverdue || row.needsReview || row.sendOverdue || row.sendSoon || row.needsSetup || row.automationError || row.nonRenewalLetterDue
            const deadlineLabel = view === 'Sent'
              ? 'Renewal sent'
              : view === 'ToSend'
                ? 'Scheduled to send'
                : row.campgroundDecision
              ? row.renewal?.renewal_sent_at ? 'Non-renewal letter sent' : 'Letter review date'
              : row.camperDeclined
                ? 'Current lease ends'
                : row.renewal?.renewal_sent_at ? 'Camper answer due' : 'Renewal should be sent'
            const deadlineDate = view === 'Sent'
              ? row.renewal?.renewal_sent_at || ''
              : view === 'ToSend'
                ? row.sendDue
                : row.campgroundDecision
              ? row.renewal?.renewal_sent_at || row.sendDue
              : row.camperDeclined
                ? row.contractEnd
                : row.renewal?.renewal_sent_at ? row.responseDue : row.sendDue
            const signingCountdown = row.renewal?.status === 'Awaiting Response' ? renewalResponseCountdownLabel(row.responseDaysRemaining) : ''
            return <article id={`renewal-${row.camper.id}`} className={`renewal-row${attention ? ' attention' : ''}${row.confirmedOpening ? ' opening' : ''}${row.renewal?.status === 'Awaiting Response' ? ' awaiting' : ''}`} key={row.camper.id}>
              <div className="renewal-row-main">
                <div className="renewal-person"><small>LOT {row.camper.lot_number || '—'}</small><strong>{camperName(row.camper)}</strong></div>
                <div className="renewal-deadline contract-col"><small>Annual contract date</small><strong>{formatAnnualDate(row.contractEnd)}</strong></div>
                <div className="renewal-deadline"><small>{deadlineLabel}</small><strong>{formatDate(deadlineDate)}</strong>{signingCountdown && <em className={row.responseOverdue ? 'overdue' : ''}>{signingCountdown}</em>}</div>
                <span className={`renewal-status${row.confirmedOpening ? ' leaving' : ''}${row.needsReview || row.nonRenewalNeedsApproval ? ' review' : ''}`}>{row.automationError ? 'Send problem' : row.needsSetup ? 'Needs dates' : row.nonRenewalNeedsApproval ? 'Letter needs approval' : row.campgroundDecision && row.renewal?.renewal_sent_at ? 'Office non-renewal sent' : row.needsReview ? 'Review now' : row.responseOverdue ? 'Reply overdue' : row.approvedToSend ? 'Approved to send' : row.renewal?.status ? statusLabels[row.renewal.status] : 'Not Started'}</span>
                <button type="button" onClick={() => setExpanded(isExpanded ? '' : row.camper.id)}>{isExpanded ? 'Close' : 'Update'} <ChevronDown size={15} /></button>
              </div>
              {isExpanded && <div className="renewal-edit">
                <label>Annual contract month<select value={draft.annual_month} onChange={(event) => updateDraft(row.camper.id, 'annual_month', event.target.value)}><option value="">Choose month</option>{months.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}</select></label>
                <label>Day<select value={draft.annual_day} onChange={(event) => updateDraft(row.camper.id, 'annual_day', event.target.value)}><option value="">Choose day</option>{Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <option key={day} value={day}>{day}</option>)}</select></label>
                <label>Decision<select value={draft.status} onChange={(event) => updateDraft(row.camper.id, 'status', event.target.value)}>{statuses.map((status) => <option key={status} value={status} disabled={status === 'Renewing' && row.renewal?.status !== 'Renewing'}>{statusLabels[status]}</option>)}</select><small>{signatureExempt ? 'This camper is signature-exempt and receives no renewal documents.' : '“Camper Renewing” is assigned automatically only after the camper completes the required signature.'}</small></label>
                <label>Rent payment plan<select value={row.camper.rent_payment_plan || 'semiannual'} onChange={(event) => setCampers((current) => current.map((camper) => camper.id === row.camper.id ? { ...camper, rent_payment_plan: event.target.value === 'quarterly' ? 'quarterly' : 'semiannual' } : camper))}><option value="semiannual">Half-and-half · 2 payments</option><option value="quarterly">Quarterly · 4 payments</option></select><small>Saved with this renewal record and used when the camper signs.</small></label>
                <label>Annual lot rent for Lot {row.camper.lot_number || '—'}<input type="number" min="1" step="0.01" value={draft.annual_rent} onChange={(event) => updateDraft(row.camper.id, 'annual_rent', event.target.value)} placeholder="Required before approval" /><small><strong>{draft.annual_rent ? `${formatMoney(Number(draft.annual_rent))} per year · ${row.camper.rent_payment_plan === 'quarterly' ? `4 payments of ${formatMoney(Number(draft.annual_rent) / 4)}` : `2 payments of ${formatMoney(Number(draft.annual_rent) / 2)}`}` : 'No price entered — this renewal cannot be approved or sent.'}</strong> This exact site price is printed on and locked into the signed renewal.</small></label>
                <div className="renewal-annual-help"><strong>Enter this once.</strong><span>The year does not matter. Every renewal is for 12 months, so the system automatically moves this date forward each year.</span></div>
                {annualPreview && <div className="renewal-edit-dates"><span>Annual date <strong>{formatAnnualDate(annualPreview)}</strong></span><span>Next automatic send <strong>{formatDate(renewalSendDate(annualPreview))}</strong></span><span>Camper reply due <strong>{formatDate(renewalResponseDueDate(annualPreview))}</strong></span><span>Possible opening <strong>{formatDate(shiftDate(annualPreview, 0, 1))}</strong></span>{row.renewal?.automation_error && <span><strong>Needs attention:</strong> {row.renewal.automation_error}</span>}</div>}
                {row.renewal?.renewal_document_id && <section className={`renewal-document-record ${String(renewalDocument?.signature_status || 'pending').toLowerCase()}`}>
                  <span><FileCheck2 size={19} /></span>
                  <div><small>EXACT RENEWAL DOCUMENT · CAMPGROUND RECORD</small><strong>{renewalDocument?.document_name || 'Seasonal renewal document'}</strong><p>{renewalDocumentSummary(renewalDocument)}</p>{renewalDocument?.signature_record_hash && <em>Secure signature proof saved</em>}</div>
                  <a href={`/documents/view/${row.renewal.renewal_document_id}`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open document</a>
                </section>}
                {!draft.renewal_sent_at && annualPreview && draft.status === 'Not Started' && <div className="renewal-approval"><div><strong>Should this camper receive an automatic renewal?</strong><small>Nothing will send unless you choose Yes. Choose the campground decision button only when Bur Oaks is declining to offer a renewal.</small></div><div><button className="no" type="button" disabled={saving === row.camper.id} onClick={() => setSendDecision(row.camper, false)}>Campground will not renew</button><button className="yes" type="button" disabled={saving === row.camper.id} onClick={() => setSendDecision(row.camper, true)}>{row.approvedToSend ? 'Yes, approved' : 'Yes, send on date'}</button></div></div>}
                {draft.status === 'Campground Not Renewing' && annualPreview && <section className="nonrenewal-letter">
                  <div className="nonrenewal-letter-head"><div><strong>Campground non-renewal letter</strong><small>This is an office decision—not a camper choice. The letter remains private and held until you approve the final send.</small></div><span>{row.renewal?.renewal_sent_at ? 'Sent' : row.renewal?.review_notified_at ? 'Approval needed' : 'Held'}</span></div>
                  <div className="nonrenewal-letter-preview">{nonRenewalPreview(row.camper, annualPreview).map((paragraph, index) => <p key={`${row.camper.id}-letter-${index}`}>{paragraph}</p>)}</div>
                  {row.renewal?.renewal_sent_at
                    ? <div className="nonrenewal-letter-sent">Sent to all saved profile email addresses on {formatDate(row.renewal.renewal_sent_at)}.</div>
                    : row.renewal?.status !== 'Campground Not Renewing'
                      ? <div className="nonrenewal-letter-actions"><small>Save this decision first. The camper will not be notified when you save it.</small></div>
                      : row.renewal.review_notified_at
                        ? <div className="nonrenewal-letter-actions"><small>Your phone alert was sent. Review the wording above, then approve the delivery.</small><button type="button" disabled={saving === row.camper.id} onClick={() => sendCampgroundNonRenewal(row.camper)}><Send size={15} /> {saving === row.camper.id ? 'Sending…' : 'Approve & Send Letter'}</button></div>
                        : <div className="nonrenewal-letter-actions"><small>Held until {formatDate(row.sendDue)}. On that date, your phone will be alerted and the camper will still receive nothing until you approve.</small></div>}
                </section>}
                <label className="notes">Private notes<textarea value={draft.notes} onChange={(event) => updateDraft(row.camper.id, 'notes', event.target.value)} placeholder="Calls, conversations, special circumstances…" /></label>
                <div className="renewal-edit-actions">
                  {signatureExempt && row.renewal?.status !== 'Renewing' && <button className="previous-system" type="button" disabled={saving === row.camper.id} onClick={() => recordSignatureExemptRenewal(row.camper)}><CheckCircle2 size={15} /> Record exempt renewal</button>}
                  {row.renewal && ['Not Started', 'Awaiting Response'].includes(row.renewal.status) && ((row.renewal.renewal_document_id && !['signed', 'not_required', 'declined'].includes(String(renewalDocument?.signature_status || '').toLowerCase())) || signedRenewalOnFile) && <button className="previous-system" type="button" disabled={saving === row.camper.id} onClick={() => recordPreviousSystemSignature(row.camper)}><FileCheck2 size={15} /> {previousSystemConfirmId === row.camper.id ? 'Confirm signed renewal' : signedRenewalOnFile ? 'Use signed renewal on file' : 'Signed in previous system'}</button>}
                  {previousSystemConfirmId === row.camper.id && <button className="previous-system" type="button" disabled={saving === row.camper.id} onClick={() => { setPreviousSystemConfirmId(''); setFeedback('') }}>Cancel</button>}
                  {!draft.renewal_sent_at && ['Not Started', 'Awaiting Response'].includes(draft.status) && <button className="mark-sent" type="button" disabled={saving === row.camper.id} onClick={() => saveRenewal(row.camper, true)}><Send size={15} /> Mark renewal sent today</button>}
                  <button className="save" type="button" disabled={saving === row.camper.id} onClick={() => saveRenewal(row.camper)}>{saving === row.camper.id ? <Clock3 size={15} /> : <Save size={15} />} {saving === row.camper.id ? 'Saving…' : 'Save renewal record'}</button>
                </div>
              </div>}
            </article>
          })}
          {!loading && !visibleRows.length && <div className="renewal-none"><CheckCircle2 size={31} /><strong>No campers match this view.</strong><small>Try View all or clear the search.</small></div>}
          {loading && <div className="renewal-none"><Clock3 size={31} /><strong>Loading renewal forecast…</strong></div>}
        </div>
      </section>

      {selectedSiteId && typeof document !== 'undefined' && createPortal(<div className="site-history-overlay">
        <button className="site-history-backdrop" type="button" onClick={() => setSelectedSiteId('')} aria-label="Close site history" />
        <aside className="site-history-panel" role="dialog" aria-modal="true" aria-labelledby="site-history-title">
          <header className="site-history-header">
            <div>
              <small>SITE RECORD · LOT {selectedRow?.camper.lot_number || siteHistory?.camper.lot_number || '—'}</small>
              <h2 id="site-history-title">{selectedRow ? camperName(selectedRow.camper) : siteHistory ? camperName(siteHistory.camper) : 'Loading site history…'}</h2>
              <p>{selectedRow?.renewal?.status ? statusLabels[selectedRow.renewal.status] : 'Renewal not started'} · Annual date {formatAnnualDate(selectedRow?.contractEnd)}</p>
            </div>
            <button className="site-history-close" type="button" onClick={() => setSelectedSiteId('')} aria-label="Close site history"><X size={20} /></button>
          </header>

          <div className="site-history-scroll">
          {siteHistoryLoading && <div className="site-history-loading"><div><LoaderCircle size={30} /><strong>Pulling the complete site record…</strong></div></div>}

          {!siteHistoryLoading && siteHistoryError && <div className="site-history-content"><div className="site-history-error"><strong>Site history did not load.</strong><p>{siteHistoryError}</p>{selectedRow && <button type="button" onClick={() => openSiteHistory(selectedRow.camper)}>Try again</button>}</div></div>}

          {!siteHistoryLoading && siteHistory && <div className="site-history-content">
            <section className="site-history-summary" aria-label="Site history summary">
              <article className={siteHistory.summary.activeNotices ? 'site-history-stat warning' : 'site-history-stat'}><span><FileWarning size={13} /> Active items</span><strong>{siteHistory.summary.activeNotices}</strong></article>
              <article className="site-history-stat"><span><ListChecks size={13} /> All site care</span><strong>{siteHistory.summary.totalNotices}</strong></article>
              <article className={siteHistory.summary.lateInvoices ? 'site-history-stat alert' : 'site-history-stat'}><span><History size={13} /> Times late</span><strong>{siteHistory.summary.lateInvoices}</strong></article>
              <article className="site-history-stat"><span><CircleDollarSign size={13} /> Balance</span><strong>{formatMoney(siteHistory.summary.openBalance)}</strong></article>
              <article className={`site-history-stat${siteHistory.usage?.signal === 'no_activity' ? ' alert' : siteHistory.usage && siteHistory.usage.signal !== 'regular' ? ' warning' : ''}`}><span><Activity size={13} /> Season use</span><strong>{siteHistory.usage ? `${Math.round(siteHistory.usage.totalKwh).toLocaleString()} kWh` : 'No data'}</strong><small>{siteHistory.usage ? `${siteHistory.usage.usageBand} · ${siteHistory.usage.readingCount} reading${siteHistory.usage.readingCount === 1 ? '' : 's'}` : 'Usage baseline unavailable'}</small></article>
            </section>

            {selectedRow && <section className="site-renewal-decision" aria-label="Renewal decision">
              <div className="site-renewal-decision-head"><strong>Annual renewal decision</strong><small>Review the dashboard and history below, then make the campground’s pre-send decision here. Camper decisions and signed renewals stay separate and protected.</small></div>
              {siteHistory.usage && <div className={`site-history-usage-callout${siteHistory.usage.signal === 'no_activity' ? ' alert' : siteHistory.usage.signal !== 'regular' ? ' warning' : ''}`}><Activity size={17} /><div><strong>{siteHistory.usage.signalLabel} · {Math.round(siteHistory.usage.totalKwh).toLocaleString()} kWh this season</strong><p>{siteHistory.usage.signalDetail} This is decision support; the office still makes the renewal decision.</p></div></div>}
              {selectedRow.renewal?.automation_error && <p className="site-decision-message" role="status">{selectedRow.renewal.automation_error}</p>}
              {selectedRenewing && !selectedRow.renewal?.automation_error && <p className="site-decision-message">Camper signed the renewal. This cycle is complete; no office approval is needed.</p>}
              {selectedCamperDeclined && <p className="site-decision-message">Camper chose not to renew. Their decision is saved separately and cannot be replaced by an office decision.</p>}
              {selectedDelivered && !selectedRenewing && !selectedCamperDeclined && <p className="site-decision-message">Renewal delivered {formatDate(selectedRow.renewal?.renewal_sent_at)}. It is now waiting for the camper, so the pre-send decision is closed.</p>}
              {!selectedDecisionLocked && <>
                <div className="site-renewal-review-fields">
                  <label>Annual lot rent<input type="number" min="1" step="0.01" value={selectedDraft?.annual_rent || ''} onChange={(event) => updateDraft(selectedRow.camper.id, 'annual_rent', event.target.value)} placeholder="Required to approve" /></label>
                  <label>Payment plan<select value={selectedRow.camper.rent_payment_plan || 'semiannual'} onChange={(event) => setCampers((current) => current.map((camper) => camper.id === selectedRow.camper.id ? { ...camper, rent_payment_plan: event.target.value === 'quarterly' ? 'quarterly' : 'semiannual' } : camper))}><option value="semiannual">2 half payments</option><option value="quarterly">4 quarterly payments</option></select></label>
                </div>
                <div className="site-renewal-decision-buttons">
                  <button className={`renew${selectedApprovedToSend ? ' selected' : ''}`} type="button" disabled={saving === selectedRow.camper.id || selectedApprovedToSend} onClick={() => setSendDecision(selectedRow.camper, true)}><CheckCircle2 size={16} /> {saving === selectedRow.camper.id ? 'Saving…' : selectedApprovedToSend ? 'Approved — will send on schedule' : 'Approve renewal'}</button>
                  <button className={`do-not-renew${selectedCampgroundDeclined ? ' selected' : ''}`} type="button" disabled={saving === selectedRow.camper.id || selectedCampgroundDeclined} onClick={() => setSendDecision(selectedRow.camper, false)}><DoorOpen size={16} /> {saving === selectedRow.camper.id ? 'Saving…' : selectedCampgroundDeclined ? 'Not approved — held' : 'Do not approve renewal'}</button>
                </div>
              </>}
              {!selectedDecisionLocked && (selectedApprovedToSend || selectedCampgroundDeclined) && <button className="site-renewal-clear" type="button" disabled={saving === selectedRow.camper.id} onClick={() => clearSendDecision(selectedRow.camper)}>Change back to undecided</button>}
              {siteDecisionMessage && <p className="site-decision-message" role="status">{siteDecisionMessage}</p>}
            </section>}

            <div className="site-history-actions">
              <button type="button" onClick={() => openRenewalEditor(selectedSiteId)}><CalendarCheck size={15} /> Update renewal</button>
              {selectedRow?.renewal?.renewal_document_id && <a href={`/documents/view/${selectedRow.renewal.renewal_document_id}`} target="_blank" rel="noreferrer"><FileCheck2 size={14} /> {String(selectedRenewalDocument?.signature_status || '').toLowerCase() === 'signed' ? 'Open signed renewal' : 'Open renewal document'}</a>}
              <a href={`/admin/campers/${selectedSiteId}`}><ExternalLink size={14} /> Full camper profile</a>
              <a href={`/admin/camper-usage?search=${encodeURIComponent(selectedRow?.camper.lot_number || siteHistory.camper.lot_number || '')}`}><Activity size={14} /> Open usage analytics</a>
              <a href="/admin/site-care"><FileWarning size={14} /> Full infraction list</a>
              <a href="/admin/invoices"><ReceiptText size={14} /> All invoices</a>
            </div>

            {selectedRow && selectedRenewing && <div className="site-history-rent-repair">
              <label>Annual rent<input aria-label="Annual rent for schedule" type="number" min="1" step="0.01" value={repairAnnualRent} onChange={(event) => setRepairAnnualRent(event.target.value)} placeholder="0.00" /></label>
              <button type="button" disabled={saving === selectedRow.camper.id} onClick={() => repairRentSchedule(selectedRow.camper)}><CircleDollarSign size={14} /> {saving === selectedRow.camper.id ? 'Repairing…' : 'Repair rent schedule'}</button>
            </div>}

            <div className="site-history-tabs" role="tablist" aria-label="Site record lists">
              <button className={siteHistoryTab === 'activity' ? 'active' : ''} type="button" role="tab" aria-selected={siteHistoryTab === 'activity'} onClick={() => setSiteHistoryTab('activity')}><History size={15} /> All activity ({siteHistory.summary.activityItems})</button>
              <button className={siteHistoryTab === 'care' ? 'active' : ''} type="button" role="tab" aria-selected={siteHistoryTab === 'care'} onClick={() => setSiteHistoryTab('care')}><FileWarning size={15} /> Site care ({siteHistory.summary.totalNotices})</button>
              <button className={siteHistoryTab === 'payments' ? 'active' : ''} type="button" role="tab" aria-selected={siteHistoryTab === 'payments'} onClick={() => setSiteHistoryTab('payments')}><ReceiptText size={15} /> Payments ({siteHistory.summary.totalInvoices})</button>
            </div>

            {siteHistoryTab === 'activity' && <section className="site-history-list">
              <div className="site-history-list-head"><h3>Complete lot activity</h3><span>Newest first</span></div>
              {siteHistory.activity.map((item) => <article className="site-history-item" key={item.id}>
                <div className="site-history-item-top"><strong>{item.title}</strong><span className="site-history-badge">{item.type}</span></div>
                {item.detail && <p>{item.detail}</p>}
                <small>{formatDateTime(item.date)}</small>
              </article>)}
              {!siteHistory.activity.length && <div className="site-history-empty"><History size={28} /><strong>No site activity recorded.</strong></div>}
            </section>}

            {siteHistoryTab === 'care' && <section className="site-history-list">
              <div className="site-history-list-head"><h3>Infraction & site-care history</h3><span>{siteHistory.summary.activeNotices} still active</span></div>
              {siteHistory.notices.map((notice) => {
                const badgeClass = notice.status === 'Resolved' ? '' : notice.status === 'Ready for Review' ? 'review' : 'open'
                return <article className="site-history-item" key={notice.id}>
                  <div className="site-history-item-top"><strong>{notice.title}</strong><span className={`site-history-badge ${badgeClass}`}>{notice.status || 'Open'}</span></div>
                  {notice.message && <p>{notice.message}</p>}
                  <small>Added {formatDateTime(notice.created_at)}{notice.due_date ? ` · Requested by ${formatDate(notice.due_date)}` : ''}{notice.priority === 'Important' ? ' · Important' : ''}</small>
                </article>
              })}
              {!siteHistory.notices.length && <div className="site-history-empty"><CheckCircle2 size={28} /><strong>No site-care infractions recorded.</strong><span>This camper has a clear history.</span></div>}
            </section>}

            {siteHistoryTab === 'payments' && <section className="site-history-list">
              <div className="site-history-list-head"><h3>Invoice & payment history</h3><span>{siteHistory.summary.paidInvoices} paid · {siteHistory.summary.lateInvoices} late</span></div>
              {siteHistory.invoices.map((invoice) => <article className="site-history-item site-history-payment" key={invoice.id}>
                <div>
                  <div className="site-history-item-top"><strong>{invoice.invoice_number || invoice.invoice_type || 'Invoice'}</strong><span className={`site-history-badge ${invoice.is_late ? 'late' : ''}`}>{invoice.is_late ? 'Late' : invoice.status || 'Open'}</span></div>
                  <p>{invoice.invoice_type || 'Campground charge'}</p>
                  <small>{invoice.paid_at ? `Paid ${formatDateTime(invoice.paid_at)}${invoice.payment_method ? ` · ${invoice.payment_method}` : ''}` : `Due ${formatDate(invoice.due_date)}`}{Number(invoice.late_fee || 0) > 0 ? ` · ${formatMoney(invoice.late_fee)} late fee` : ''}</small>
                </div>
                <div className="site-history-payment-amount"><strong>{formatMoney(invoice.total_due)}</strong><small>{String(invoice.status || 'open').toUpperCase()}</small></div>
              </article>)}
              {!siteHistory.invoices.length && <div className="site-history-empty"><ReceiptText size={28} /><strong>No invoices recorded.</strong></div>}
              <p className="site-history-footnote">“Times late” counts invoices with a late fee, invoices paid after their due date, and invoices that are currently past due. Cancelled, void, and refunded invoices are not counted.</p>
            </section>}
          </div>}
          </div>
        </aside>
      </div>, document.body)}
    </main>
  )
}
