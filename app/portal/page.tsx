'use client'

import { sickOfWinterEvent } from '../../lib/sick-of-winter-event'
import { CANCELLED_NEW_YEARS_EVE_2026_ID } from '../../lib/cancelled-events'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  AlertTriangle,
  Bell,
  CakeSlice,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  ClipboardCheck,
  Droplets,
  Eye,
  FileText,
  Gauge,
  Gift,
  Home,
  Leaf,
  LogOut,
  MapPin,
  Megaphone,
  MessageCircle,
  PartyPopper,
  ReceiptText,
  ShieldCheck,
  Soup,
  Sparkles,
  TentTree,
  UserRound,
  UsersRound,
  UtensilsCrossed,
  Wrench,
  X,
  Zap,
} from 'lucide-react'
import CommunityHomeCard from '../../components/CommunityHomeCard'
import AppBadgePermission from '../../components/AppBadgePermission'
import CommunityUnreadBadge from '../../components/CommunityUnreadBadge'
import { isAnnouncementExpired } from '../../lib/announcement-expiration'
import { getCurrentCamper, supabase } from '../../lib/supabase'
import { saveSmsConsentPreference } from '../../lib/sms-consent'
import PortalWeather, { PortalWeatherDockButton, PortalWeatherMini } from '../../components/PortalWeather'
import EventFlyerShowcase from '../../components/EventFlyerShowcase'
import { dinnerTimeLabel, dinnerTimeShortLabel, saturdayDinners2026 } from '../../lib/saturday-dinners'
import { thanksgivingDinnerDate } from '../../lib/thanksgiving-dinner'
import { getSewerPumpOutFeeForLot } from '../../lib/sewer-pump-fees'
import { isPumpOutWaitingForService } from '../../lib/pump-out-status'
import { camperMaintenanceStatus, camperPumpOutStatus } from '../../lib/camper-service-status'
import { getSeasonalTheme } from '../../lib/seasonal-theme'
import { dueDateTimingBucket, isInvoiceDueNow, isInvoiceDueNowOrWithinDays, isInvoiceDueWithinDays, isInvoiceOutstanding, totalInvoiceBalance } from '../../lib/invoice-balance'
import type { LotRentScheduleEntry } from '../../lib/camper-lot-rent-schedule'
import { camperHouseholdName } from '../../lib/camper-household'

const serviceLinks = [
  {
    href: '/site',
    title: 'My Site',
    description: 'See your lot, account status, documents, and site details.',
    icon: Home,
    accent: 'green',
  },
  {
    href: '/invoices',
    title: 'Invoices & AutoPay',
    description: 'View balances, pay invoices, or manage AutoPay.',
    icon: ReceiptText,
    accent: 'gold',
  },
  {
    href: '/electric',
    title: 'Electric Usage',
    description: 'Review meter readings, usage, and billing history.',
    icon: Zap,
    accent: 'blue',
  },
  {
    href: '/maintenance',
    title: 'Maintenance',
    description: 'Submit a request and follow its progress.',
    icon: Wrench,
    accent: 'orange',
  },
  {
    href: '/calendar',
    title: 'Events Calendar',
    description: 'See what is happening around the campground.',
    icon: CalendarDays,
    accent: 'green',
  },
  {
    href: '/dinners',
    title: 'Saturday Dinners',
    description: 'See the monthly menu and tell us what you are bringing.',
    icon: Soup,
    accent: 'gold',
  },
  {
    href: '/documents',
    title: 'My Documents',
    description: 'Open forms, notices, and files shared with you.',
    icon: FileText,
    accent: 'plum',
  },
  {
    href: '/profile',
    title: 'Camper Profile',
    description: 'Update contact info, vehicles, text alerts, and optional insurance.',
    icon: UserRound,
    accent: 'slate',
  },
  {
    href: '/updates',
    title: 'Updates & Notices',
    description: 'Read full campground announcements and contact the office.',
    icon: Megaphone,
    accent: 'orange',
  },
  {
    href: '/messages',
    title: 'Chat with the Office',
    description: 'Chat privately with Bur Oaks and see your replies.',
    icon: MessageCircle,
    accent: 'blue',
  },
  {
    href: '/directory',
    title: 'Camper Directory',
    description: 'Find campground neighbors who have chosen to be listed.',
    icon: UsersRound,
    accent: 'green',
  },
]

function formatDate(value?: string) {
  if (!value) return 'Date coming soon'

  const date = new Date(`${value}T12:00:00`)

  if (Number.isNaN(date.getTime())) return value

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function dinnerSignupHref(date?: string) {
  if (!date) return '/dinners'
  return date === thanksgivingDinnerDate ? '/thanksgiving' : `/dinners?date=${date}`
}

function formatFriendlyToday() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  })
}

function getPortalSeason() {
  const month = new Date().getMonth()

  if (month >= 2 && month <= 4) return 'spring'
  if (month >= 5 && month <= 7) return 'summer'
  if (month >= 8 && month <= 10) return 'fall'
  return 'winter'
}

type BirthdayEntry = {
  recipientCamperId: string
  profile: 'primary' | 'secondary'
  name: string
  lotNumber: string | null
  day: number
  isToday: boolean
  isMine: boolean
  wishCount: number
  sentByMe: boolean
}

type BirthdayBoard = {
  monthName: string
  birthdays: BirthdayEntry[]
  setupRequired: boolean
}

type OfficeBirthdayGreeting = {
  id: string
  profile: 'primary' | 'secondary'
  message: string
  sentAt: string
  celebrationYear: number
}

const emptyBirthdayBoard: BirthdayBoard = {
  monthName: new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date()),
  birthdays: [],
  setupRequired: false,
}

export default function CamperPortalPage() {
  const [camper, setCamper] = useState<any>(null)
  const [invoices, setInvoices] = useState<any[]>([])
  const [rentSchedule, setRentSchedule] = useState<LotRentScheduleEntry[]>([])
  const [authorizedBillingAccounts, setAuthorizedBillingAccounts] = useState<any[]>([])
  const [documents, setDocuments] = useState<any[]>([])
  const [events, setEvents] = useState<any[]>([])
  const [eventRsvps, setEventRsvps] = useState<any[]>([])
  const [eventRsvpSaving, setEventRsvpSaving] = useState('')
  const [eventRsvpMessage, setEventRsvpMessage] = useState('')
  const eventRsvpSavingRef = useRef('')
  const [announcements, setAnnouncements] = useState<any[]>([])
  const [alerts, setAlerts] = useState<any[]>([])
  const [maintenanceTickets, setMaintenanceTickets] = useState<any[]>([])
  const [pumpOutRequests, setPumpOutRequests] = useState<any[]>([])
  const [pumpOutServiceLots, setPumpOutServiceLots] = useState<string[]>([])
  const [pumpOutServiceAccounts, setPumpOutServiceAccounts] = useState<Array<{ serviceLot: string; billingLot: string }>>([])
  const [selectedPumpLot, setSelectedPumpLot] = useState('')
  const [officePendingMessages, setOfficePendingMessages] = useState<any[]>([])
  const [latestElectric, setLatestElectric] = useState<any>(null)
  const [unreadOfficeMessages, setUnreadOfficeMessages] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [extrasError, setExtrasError] = useState('')
  const [lowDataMode, setLowDataMode] = useState(false)
  const lowDataModeRef = useRef(false)
  const [pumpMessage, setPumpMessage] = useState('')
  const [requestingPump, setRequestingPump] = useState(false)
  const requestingPumpRef = useRef(false)
  const [showPumpConfirm, setShowPumpConfirm] = useState(false)
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const [showWeatherSheet, setShowWeatherSheet] = useState(false)
  const [birthdayBoard, setBirthdayBoard] = useState<BirthdayBoard>(emptyBirthdayBoard)
  const [officeBirthdayGreetings, setOfficeBirthdayGreetings] = useState<OfficeBirthdayGreeting[]>([])
  const [birthdaySending, setBirthdaySending] = useState('')
  const [birthdayMessage, setBirthdayMessage] = useState('')
  const [siteCareNotices, setSiteCareNotices] = useState<any[]>([])
  const [siteCareUpdating, setSiteCareUpdating] = useState('')
  const [siteCareMessage, setSiteCareMessage] = useState('')
  const [smsPromptDecision, setSmsPromptDecision] = useState('')
  const [smsPromptChecked, setSmsPromptChecked] = useState(false)
  const [smsPromptSaving, setSmsPromptSaving] = useState(false)
  const [smsPromptMessage, setSmsPromptMessage] = useState('')

  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    const savedLowDataMode = window.localStorage.getItem('bur-oaks-low-data-mode')
    const preferLowData = savedLowDataMode === 'on' || (
      savedLowDataMode !== 'off' && Boolean(connection?.saveData || ['slow-2g', '2g'].includes(String(connection?.effectiveType || '')))
    )
    lowDataModeRef.current = preferLowData
    setLowDataMode(preferLowData)

    async function loadDashboard() {
      setLoadError('')
      setExtrasError('')
      try {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser()

        if (userError) throw userError

        if (!user) {
          window.location.href = '/login'
          return
        }

        const savedSmsPromptDecision = String(
          user.user_metadata?.bur_oaks_sms_prompt_decision || ''
        ).toLowerCase()
        setSmsPromptDecision(
          savedSmsPromptDecision === 'accepted' || savedSmsPromptDecision === 'declined'
            ? savedSmsPromptDecision
            : ''
        )

        const camperData = await getCurrentCamper()

        if (camperData?.role?.toLowerCase() === 'admin') {
          window.location.replace('/admin')
          return
        }

        if (camperData?.role?.toLowerCase() === 'maintenance') {
          window.location.replace('/maintenance/dashboard')
          return
        }

        if (camperData?.role?.toLowerCase() === 'event_coordinator') {
          window.location.replace('/community')
          return
        }

        if (!camperData) {
          await supabase.auth.signOut()
          window.location.replace('/login?account=inactive')
          return
        }

        setCamper(camperData)

        const today = new Date().toISOString().split('T')[0]
        const {
          data: { session },
        } = await supabase.auth.getSession()
        const [invoiceResult, documentResult, maintenanceResult, messageResult, pumpOutResult, pendingOfficeResult, siteCareResult, authorizedBillingResult] =
          await Promise.all([
            session?.access_token
              ? fetch('/api/camper-invoices', {
                  headers: { Authorization: `Bearer ${session.access_token}` },
                })
                  .then(async (response) => {
                    const result = await response.json()
                    if (!response.ok) throw new Error(result.error || 'Unable to load camper invoices.')
                    return result
                  })
                  .catch(async () => {
                    const { data, error } = await supabase
                      .from('invoices')
                      .select('*')
                      .eq('camper_id', camperData.id)
                    return { invoices: data || [], error }
                  })
              : Promise.resolve({ invoices: [] }),
            session?.access_token
              ? fetch('/api/camper-documents', {
                  headers: { Authorization: `Bearer ${session.access_token}` },
                })
                  .then((response) => response.ok ? response.json() : null)
                  .catch(() => null)
              : Promise.resolve(null),
            supabase
              .from('maintenance_tickets')
              .select('*')
              .eq('lot_number', camperData.lot_number)
              .order('created_at', { ascending: false })
              .limit(5),
            supabase
              .from('office_messages')
              .select('id', { count: 'exact', head: true })
              .eq('camper_id', camperData.id)
              .eq('sender_role', 'admin')
              .is('camper_archived_at', null)
              .is('read_by_camper_at', null),
            session?.access_token
              ? fetch('/api/sewer-pump-out', {
                  headers: { Authorization: `Bearer ${session.access_token}` },
                })
                  .then((response) => response.ok ? response.json() : null)
                  .catch(() => null)
              : Promise.resolve(null),
            supabase
              .from('office_messages')
              .select('id,body,created_at,read_by_admin_at')
              .eq('camper_id', camperData.id)
              .eq('sender_role', 'camper')
              .is('camper_archived_at', null)
              .is('read_by_admin_at', null)
              .order('created_at', { ascending: false })
              .limit(3),
            supabase
              .from('site_care_notices')
              .select('*')
              .eq('camper_id', camperData.id)
              .neq('status', 'Resolved')
              .order('created_at', { ascending: false }),
            session?.access_token
              ? fetch('/api/authorized-billing', {
                  headers: { Authorization: `Bearer ${session.access_token}` },
                })
                  .then((response) => response.ok ? response.json() : null)
                  .catch(() => null)
              : Promise.resolve(null),
          ])

        const dashboardReadFailed = [
          maintenanceResult,
          messageResult,
          pendingOfficeResult,
          siteCareResult,
        ].some((result) => Boolean(result?.error)) || Boolean(
          invoiceResult?.error ||
          !documentResult ||
          !pumpOutResult ||
          !authorizedBillingResult
        )

        if (dashboardReadFailed) {
          setLoadError('Some portal information could not be loaded. Nothing was changed. Check your connection and try again.')
          return
        }

        setInvoices(invoiceResult?.invoices || [])
        setRentSchedule(invoiceResult?.rentSchedule || [])
        setAuthorizedBillingAccounts(authorizedBillingResult?.accounts || [])
        setDocuments(documentResult?.documents || [])
        setMaintenanceTickets(maintenanceResult.data || [])
        setUnreadOfficeMessages(messageResult.count || 0)
        setPumpOutRequests(pumpOutResult?.requests || [])
        setPumpOutServiceLots(pumpOutResult?.serviceLots || [camperData.lot_number].filter(Boolean))
        setPumpOutServiceAccounts(pumpOutResult?.serviceAccounts || [])
        setOfficePendingMessages(pendingOfficeResult.data || [])
        setSiteCareNotices(siteCareResult.data || [])
        setLoading(false)

        try {
          const [electricResult, eventResult, announcementResult, eventRsvpResult, alertResult, birthdayResult] = await Promise.all([
            lowDataModeRef.current
              ? Promise.resolve({ data: null, error: null })
              : supabase
                  .from('electric_readings')
                  .select('*')
                  .eq('camper_id', camperData.id)
                  .order('reading_date', { ascending: false })
                  .limit(1)
                  .maybeSingle(),
            supabase
              .from('events')
              .select('*')
              .neq('id', CANCELLED_NEW_YEARS_EVE_2026_ID)
              .gte('event_date', today)
              .order('event_date', { ascending: true })
              .limit(12),
            supabase
              .from('announcements')
              .select('*')
              .eq('is_active', true)
              .order('created_at', { ascending: false })
              .limit(3),
            supabase
              .from('event_rsvps')
              .select('event_id,response')
              .eq('camper_id', camperData.id),
            supabase
              .from('text_reminders')
              .select('*')
              .order('sent_at', { ascending: false })
              .limit(4),
            session?.access_token && !lowDataModeRef.current
              ? fetch('/api/birthdays', {
                  headers: { Authorization: `Bearer ${session.access_token}` },
                })
                  .then((response) => response.ok ? response.json() : null)
                  .catch(() => null)
              : Promise.resolve({ success: false, skippedForLowData: lowDataModeRef.current }),
          ])

          const extrasReadFailed = [electricResult, eventResult, eventRsvpResult, announcementResult, alertResult]
            .some((result) => Boolean(result?.error)) || !birthdayResult
          if (extrasReadFailed) {
            setExtrasError('Account tasks are current, but some campground extras could not be refreshed. You can keep using billing, documents, messages, and services safely.')
          }

          setLatestElectric(electricResult.data || null)
          setEvents(eventResult.data || [])
          setEventRsvps(eventRsvpResult.data || [])
          setAnnouncements((announcementResult.data || []).filter((item) => !isAnnouncementExpired(item)))
          let dismissedAlertIds = new Set<string>()
          try {
            const saved = window.localStorage.getItem(`bur-oaks-dismissed-alerts-${camperData.id}`)
            dismissedAlertIds = new Set((JSON.parse(saved || '[]') || []).map((id: unknown) => String(id)))
          } catch {
            dismissedAlertIds = new Set()
          }
          setAlerts((alertResult.data || []).filter((alert: any) => !dismissedAlertIds.has(String(alert.id))))
          if (birthdayResult?.success) {
            setBirthdayBoard({
              monthName: birthdayResult.monthName || emptyBirthdayBoard.monthName,
              birthdays: birthdayResult.birthdays || [],
              setupRequired: Boolean(birthdayResult.setupRequired),
            })
            setOfficeBirthdayGreetings(birthdayResult.officeGreetings || [])
          }
        } catch (error) {
          console.warn('Unable to refresh optional portal extras:', error)
          setExtrasError('Account tasks are current, but some campground extras could not be refreshed. You can keep using billing, documents, messages, and services safely.')
        }
      } catch (error) {
        console.error('Unable to load camper portal:', error)
        setLoadError('Some portal information could not be loaded. Nothing was changed. Check your connection and try again.')
      } finally {
        setLoading(false)
      }
    }

    loadDashboard()

    const refresh = () => loadDashboard()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, 2 * 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)

    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [])

  async function handleLogout() {
    await supabase.auth.signOut()
    window.location.href = '/login'
  }

  function toggleLowDataMode() {
    const next = !lowDataMode
    lowDataModeRef.current = next
    setLowDataMode(next)
    setShowWeatherSheet(false)
    window.localStorage.setItem('bur-oaks-low-data-mode', next ? 'on' : 'off')
    if (!next) window.location.reload()
  }

  async function updateSiteCareNotice(noticeId: string, action: 'acknowledge' | 'ready_for_review') {
    setSiteCareUpdating(noticeId)
    setSiteCareMessage('')
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const response = await fetch('/api/site-care-notices', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({ id: noticeId, action }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || 'Unable to update this notice.')
      setSiteCareNotices((current) => current.map((notice) => notice.id === noticeId ? result.notice : notice))
      setSiteCareMessage(action === 'acknowledge' ? 'Thank you. The office can see that you received this notice.' : 'Thank you. The office has been told this is ready for review.')
    } catch (error: any) {
      setSiteCareMessage(error?.message || 'Unable to update this notice.')
    } finally {
      setSiteCareUpdating('')
    }
  }

  function dismissPortalAlert(alertId: string) {
    if (!camper?.id) return
    const key = `bur-oaks-dismissed-alerts-${camper.id}`
    let existing: string[] = []

    try {
      existing = JSON.parse(window.localStorage.getItem(key) || '[]') || []
    } catch {
      existing = []
    }

    const next = Array.from(new Set([...existing, String(alertId)])).slice(-100)
    window.localStorage.setItem(key, JSON.stringify(next))
    setAlerts((current) => current.filter((alert) => String(alert.id) !== String(alertId)))
  }

  function dismissAllPortalAlerts() {
    if (!camper?.id || alerts.length === 0) return
    const key = `bur-oaks-dismissed-alerts-${camper.id}`
    let existing: string[] = []

    try {
      existing = JSON.parse(window.localStorage.getItem(key) || '[]') || []
    } catch {
      existing = []
    }

    const next = Array.from(new Set([...existing, ...alerts.map((alert) => String(alert.id))])).slice(-100)
    window.localStorage.setItem(key, JSON.stringify(next))
    setAlerts([])
  }

  async function requestSewerPumpOut() {
    if (requestingPumpRef.current) return

    requestingPumpRef.current = true
    setRequestingPump(true)
    setShowPumpConfirm(false)
    setPumpMessage('Sending your sewer pump-out request…')

    try {
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token

      if (!token) {
        window.location.href = '/login'
        return
      }

      const response = await fetch('/api/sewer-pump-out', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ serviceLot: selectedPumpLot || camper?.lot_number }),
      })
      const result = await response.json().catch(() => null)

      if (!response.ok) {
        setPumpMessage(result?.error || 'Unable to send pump-out request. Nothing new was added by this confirmed response.')
        return
      }

      let emailNote = ''
      if (result?.duplicate) {
        setPumpMessage(`Lot ${result?.serviceLot || selectedPumpLot || camper?.lot_number || 'your site'} is already on the sewer pump-out list. No duplicate charge was added.`)
        return
      }

      if (result?.emailStatus === 'failed') emailNote = ' Office email alert failed, but the request was saved.'
      if (result?.emailStatus === 'skipped') emailNote = ' Office email alert skipped, but the request was saved.'

      const serviceLot = result?.serviceLot || selectedPumpLot || camper?.lot_number || 'your site'
      const billingLot = result?.billingLot || camper?.lot_number || 'your account'
      const chargeAmount = Number(result?.chargeAmount || getSewerPumpOutFeeForLot(serviceLot, 10))
      setPumpOutRequests((current) => result?.request
        ? [result.request, ...current.filter((request) => String(request.id) !== String(result.request.id))]
        : current)
      setPumpMessage(`Sewer pump-out requested for Lot ${serviceLot}. $${chargeAmount.toFixed(2)} will be added to the next electric bill for Lot ${billingLot}.${emailNote}`)
    } catch {
      setPumpMessage('We could not confirm whether your pump-out request was saved. Check the pump-out status here before trying again so you do not request it twice.')
    } finally {
      requestingPumpRef.current = false
      setRequestingPump(false)
    }
  }

  async function saveEventRsvp(eventId: string, responseValue: 'Going' | 'Maybe' | 'Not Going') {
    if (!eventId || eventRsvpSavingRef.current) return

    eventRsvpSavingRef.current = eventId
    setEventRsvpSaving(eventId)
    setEventRsvpMessage('Saving your RSVP…')

    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) {
        window.location.href = '/login'
        return
      }

      const response = await fetch('/api/event-rsvp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ eventId, response: responseValue }),
      })
      const result = await response.json().catch(() => null)

      if (!response.ok) {
        throw new Error(result?.error || 'Unable to save your RSVP.')
      }

      setEventRsvps((current) => [
        ...current.filter((item) => String(item.event_id) !== eventId),
        { event_id: eventId, response: result?.myResponse || responseValue },
      ])
      setEventRsvpMessage(`Saved — ${responseValue === 'Not Going' ? 'can’t make it' : responseValue.toLowerCase()}. You can change this anytime.`)
    } catch (error: any) {
      setEventRsvpMessage(error?.message || 'Your RSVP could not be confirmed. Please try again.')
    } finally {
      eventRsvpSavingRef.current = ''
      setEventRsvpSaving('')
    }
  }

  async function sendBirthdayWish(birthday: BirthdayEntry) {
    const key = `${birthday.recipientCamperId}:${birthday.profile}`
    if (birthdaySending || birthday.sentByMe || birthday.isMine) return

    const {
      data: { session },
    } = await supabase.auth.getSession()

    if (!session?.access_token) {
      window.location.href = '/login'
      return
    }

    setBirthdaySending(key)
    setBirthdayMessage(`Sending birthday cheer to ${birthday.name}…`)

    try {
      const response = await fetch('/api/birthdays', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          recipientCamperId: birthday.recipientCamperId,
          profile: birthday.profile,
        }),
      })
      const result = await response.json().catch(() => null)

      if (!response.ok) {
        setBirthdayMessage(result?.error || 'Unable to send birthday cheer right now.')
        return
      }

      if (result?.board) {
        setBirthdayBoard({
          monthName: result.board.monthName || birthdayBoard.monthName,
          birthdays: result.board.birthdays || [],
          setupRequired: Boolean(result.board.setupRequired),
        })
      }
      setBirthdayMessage(
        result?.alreadySent
          ? `You already sent ${birthday.name} birthday cheer this year.`
          : `🎉 Birthday cheer sent to ${birthday.name}!`
      )
    } catch {
      setBirthdayMessage('Unable to send birthday cheer right now.')
    } finally {
      setBirthdaySending('')
    }
  }

  async function saveSmsPromptDecision(decision: 'accepted' | 'declined') {
    if (!camper?.id || smsPromptSaving) return

    if (decision === 'accepted' && ![camper.phone, camper.alternate_phone, camper.second_profile_phone].some((phone) => String(phone || '').trim())) {
      setSmsPromptMessage('Add at least one mobile phone number to your profile before turning on text alerts.')
      return
    }

    setSmsPromptSaving(true)
    setSmsPromptMessage('')

    try {
      if (decision === 'accepted') {
        const data = await saveSmsConsentPreference(true)
        setCamper(data)
      }

      const decidedAt = new Date().toISOString()
      const { error: metadataError } = await supabase.auth.updateUser({
        data: {
          bur_oaks_sms_prompt_decision: decision,
          bur_oaks_sms_prompt_decided_at: decidedAt,
        },
      })

      if (metadataError) throw metadataError
      setSmsPromptDecision(decision)
    } catch (error: any) {
      setSmsPromptMessage(error?.message || 'Unable to save your choice. Please try again.')
    } finally {
      setSmsPromptSaving(false)
    }
  }

  if (loading) {
    return (
      <main className="camper-portal-page">
        <div className="portal-loading">
          <TentTree size={34} />
          <p>Opening your camper portal…</p>
        </div>
      </main>
    )
  }

  if (loadError) {
    return (
      <main className="camper-portal-page">
        <div className="portal-shell">
          <header className="portal-premium-header">
            <div className="portal-premium-brandline">
              <a href="/portal"><img src="/bur-oaks-logo.png" alt="Bur Oaks Campground" /><span><strong>Bur Oaks Campground</strong><small>Camper Portal</small></span></a>
              <button type="button" onClick={handleLogout}><LogOut size={17} /><span>Sign out</span></button>
            </div>
            <div className="portal-premium-welcome">
              <div><small>{formatFriendlyToday()}</small><h1>Your account summary is temporarily unavailable.</h1></div>
              <span>LOT {camper?.lot_number || '—'}</span>
            </div>
          </header>
          <section className="portal-load-warning" role="alert" aria-labelledby="portal-load-error-title">
            <AlertTriangle size={24} aria-hidden="true" />
            <div>
              <strong id="portal-load-error-title">We could not verify the complete account.</strong>
              <p>{loadError}</p>
              <p>Balances, documents, messages, and service statuses are hidden until every required account check succeeds.</p>
            </div>
            <button type="button" onClick={() => window.location.reload()}>Try again</button>
          </section>
        </div>
      </main>
    )
  }

  const dueNowInvoices = invoices.filter((invoice) => isInvoiceDueNow(invoice))
  const openBalance = totalInvoiceBalance(dueNowInvoices)
  const balanceWindowInvoices = invoices.filter((invoice) => isInvoiceDueNowOrWithinDays(invoice, 15))
  const balanceWindowTotal = totalInvoiceBalance(balanceWindowInvoices)
  const upcomingBalanceWindowCount = balanceWindowInvoices.length - dueNowInvoices.length
  const ownedOpenInvoices = invoices.filter((invoice) => isInvoiceOutstanding(invoice))
  const totalOpenBalance = totalInvoiceBalance(ownedOpenInvoices)
  const nextOwnedOpenInvoice = [...ownedOpenInvoices]
    .filter((invoice) => invoice.due_date)
    .sort((left, right) => String(left.due_date).localeCompare(String(right.due_date)))[0]
  const nextPaymentHref = nextOwnedOpenInvoice?.id
    ? `/invoices/${encodeURIComponent(String(nextOwnedOpenInvoice.id))}`
    : '/invoices'
  const accessibleInvoices = Array.from(new Map<string, any>([
    ...invoices,
    ...authorizedBillingAccounts.flatMap((account) => account.invoices || []),
  ].map((invoice): [string, any] => [String(invoice.id), invoice])).values())
  const upcoming30Invoices = accessibleInvoices
    .filter((invoice) => isInvoiceDueWithinDays(invoice, 30))
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
  const upcoming30Balance = totalInvoiceBalance(upcoming30Invoices)
  const nextUpcomingBill = upcoming30Invoices[0]
  const nextScheduledRent = rentSchedule.find((entry) => entry.status === 'scheduled' &&
    (isInvoiceDueWithinDays({ due_date: entry.dueDate }, 30) || dueDateTimingBucket(entry.dueDate) === 'due-now'))
  const nextScheduledRentLabel = nextScheduledRent
    ? `$${nextScheduledRent.amount.toFixed(2)} lot rent due ${formatDate(nextScheduledRent.dueDate)}`
    : ''
  const scheduledRentHref = nextScheduledRent
    ? `/invoices?view=${dueDateTimingBucket(nextScheduledRent.dueDate)}#invoices-due-now`
    : '/invoices'
  const nextEvent = events[0]
  const winterParty = events.find((event) => event.id === sickOfWinterEvent.id)
  const winterPartyResponse = eventRsvps.find((rsvp) => rsvp.event_id === winterParty?.id)?.response || ''
  const documentsNeedingSignature = documents.filter(
    (document) =>
      document.signature_status !== 'signed' &&
      document.signature_status !== 'not_required' &&
      document.signature_status !== 'declined'
  )
  const insuranceOnFile = documents.some(
    (document) => document.document_type === 'Golf Cart Insurance'
  )
  const activeMaintenance = maintenanceTickets.filter(
    (ticket) => !camperMaintenanceStatus(ticket).complete
  )
  const activePumpOutRequests = pumpOutRequests.filter(
    isPumpOutWaitingForService
  )
  const activeSiteCare = siteCareNotices.filter((notice) => notice.status !== 'Resolved')
  const latestMaintenance = maintenanceTickets[0]
  const latestMaintenanceStatus = latestMaintenance ? camperMaintenanceStatus(latestMaintenance).label : 'No active requests'
  const maintenanceHeadline = activeMaintenance.length
    ? `${latestMaintenanceStatus} · ${activeMaintenance.length} active`
    : latestMaintenance && camperMaintenanceStatus(latestMaintenance).complete
      ? 'Completed'
      : 'No active requests'
  const maintenanceDetail = latestMaintenance
    ? `${latestMaintenance.title || 'Latest request'} · ${latestMaintenanceStatus}`
    : 'No open maintenance requests for your lot right now.'
  const latestAnnouncement = announcements[0]
  const profileFields = [
    camper?.phone,
    camper?.emergency_contact_name,
    camper?.emergency_contact_phone,
    camper?.vehicle_make,
    camper?.vehicle_model,
    camper?.license_plate,
  ]
  const completedProfileFields = profileFields.filter(Boolean).length
  const profileCompletion = Math.round((completedProfileFields / profileFields.length) * 100)
  const contactInfoComplete = Boolean(camper?.email || camper?.secondary_email) && Boolean(camper?.phone)
  const mailingAddressComplete = Boolean(
    camper?.mailing_address_line1 &&
    camper?.mailing_city &&
    camper?.mailing_state &&
    camper?.mailing_zip
  )
  const firstLoginTasks = [
    {
      label: 'Confirm phone and email',
      detail: 'So the office can reach the right person quickly.',
      complete: contactInfoComplete,
      href: '/profile',
    },
    {
      label: 'Add mailing address',
      detail: 'Required for paper notices if we ever need to mail something.',
      complete: mailingAddressComplete,
      href: '/profile',
    },
    {
      label: 'Review documents',
      detail: documentsNeedingSignature.length ? `${documentsNeedingSignature.length} waiting for signature.` : 'Documents are caught up.',
      complete: documentsNeedingSignature.length === 0,
      href: '/documents',
    },
    {
      label: 'Check payments',
      detail: dueNowInvoices.length ? `${dueNowInvoices.length} invoice${dueNowInvoices.length === 1 ? '' : 's'} due now.` : 'No payment is due right now.',
      complete: dueNowInvoices.length === 0,
      href: '/invoices',
    },
    {
      label: 'Choose your text alert preference',
      detail: smsPromptDecision === 'declined'
        ? 'You chose not to receive text alerts. You can turn them on later in Profile.'
        : 'Get office notices, bill reminders, and urgent updates faster.',
      complete: Boolean(smsPromptDecision),
      href: smsPromptDecision ? '/profile' : '/portal#text-alert-choice',
    },
  ]
  const completedTasks = firstLoginTasks.filter((task) => task.complete).length
  const onboardingComplete = completedTasks === firstLoginTasks.length
  const weekendFocus = activeSiteCare.length
    ? {
        href: '#site-care',
        title: 'Site care notice',
        detail: `${activeSiteCare.length} site item${activeSiteCare.length === 1 ? '' : 's'} from the office to review.`,
        action: 'Review site care',
      }
    : documentsNeedingSignature.length
    ? {
        href: '/documents',
        title: 'Signature needed',
        detail: `${documentsNeedingSignature.length} document${documentsNeedingSignature.length === 1 ? '' : 's'} waiting for you.`,
        action: 'Review documents',
      }
    : dueNowInvoices.length
      ? {
          href: '/invoices',
          title: 'Balance to review',
          detail: `$${openBalance.toFixed(2)} due across ${dueNowInvoices.length} invoice${dueNowInvoices.length === 1 ? '' : 's'}.`,
          action: 'Open billing',
        }
      : nextEvent
        ? {
            href: '/calendar',
            title: 'Plan around the next event',
            detail: `${nextEvent.title} is coming up ${formatDate(nextEvent.event_date)}.`,
            action: 'View calendar',
          }
        : {
            href: '/maintenance',
            title: 'Everything looks calm',
            detail: 'No urgent portal items right now. Enjoy your time at Bur Oaks.',
            action: 'Need maintenance?',
        }
  const today = new Date().toISOString().slice(0, 10)
  const upcomingDinners = saturdayDinners2026
    .filter((dinner) => dinner.date >= today && !dinner.closed)
    .slice(0, 2)
  const siteReadiness = [
    { label: 'Profile', value: `${profileCompletion}%`, complete: profileCompletion >= 80 },
    { label: 'Documents', value: documentsNeedingSignature.length ? `${documentsNeedingSignature.length} open` : 'Clear', complete: documentsNeedingSignature.length === 0 },
    { label: 'Open balance', value: `$${totalOpenBalance.toFixed(2)}`, complete: dueNowInvoices.length === 0 },
    { label: 'Maintenance', value: activeMaintenance.length ? latestMaintenanceStatus : latestMaintenance?.status === 'Completed' ? 'Completed' : 'None', complete: activeMaintenance.length === 0 },
  ]
  const urgentCount =
    (documentsNeedingSignature.length ? 1 : 0) +
    (dueNowInvoices.length ? 1 : 0) +
    (activeMaintenance.length ? 1 : 0) +
    (activePumpOutRequests.length ? 1 : 0) +
    (officePendingMessages.length ? 1 : 0)
    + (activeSiteCare.length ? 1 : 0)
  const nextDinner = upcomingDinners[0]
  const portalMood = urgentCount
    ? `${urgentCount} thing${urgentCount === 1 ? '' : 's'} need attention`
    : 'Your portal is all caught up'
  const portalSeason = getPortalSeason()
  const seasonalTheme = getSeasonalTheme()
  const urgentAnnouncement = announcements.find((announcement) => announcement.is_urgent)
  const campgroundPulse = [
    {
      label: 'Next dinner',
      value: nextDinner ? `${nextDinner.month} ${nextDinner.day}` : 'Menu',
      detail: nextDinner?.menu || 'View schedule',
      href: dinnerSignupHref(nextDinner?.date),
      icon: Soup,
    },
    {
      label: 'Next event',
      value: nextEvent?.title || 'Calendar',
      detail: nextEvent ? formatDate(nextEvent.event_date) : 'See what is coming up',
      href: '/calendar',
      icon: CalendarDays,
    },
    {
      label: 'Office notes',
      value: announcements.length ? announcements.length : 'Clear',
      detail: urgentAnnouncement ? 'Urgent notice posted' : latestAnnouncement?.title || 'No new announcements',
      href: '/updates',
      icon: Megaphone,
    },
    {
      label: 'Weather plan',
      value: 'Live forecast',
      detail: 'Check the weekend before you pack',
      href: '#weather',
      icon: Sparkles,
    },
  ]
  const camperInitials = `${camper?.first_name?.[0] || ''}${camper?.last_name?.[0] || ''}`.toUpperCase() || 'BO'
  const welcomeNames = [camper?.first_name, camper?.second_profile_first_name]
    .map((name) => String(name || '').trim())
    .filter(Boolean)
    .join(' and ') || 'Camper'
  const householdName = camperHouseholdName(camper)
  const identityBadges = [
    { label: 'Profile', value: `${profileCompletion}%`, complete: profileCompletion >= 80 },
    { label: 'Insurance', value: insuranceOnFile ? 'On file' : 'Optional', complete: true },
    { label: 'Texts', value: camper?.sms_opt_in ? 'On' : 'Off', complete: camper?.sms_opt_in === true },
  ]
  const whatIsNew = [
    ...(activeSiteCare.length
      ? [{
          href: '#site-care',
          label: 'Site care',
          title: `${activeSiteCare.length} notice${activeSiteCare.length === 1 ? '' : 's'} from the office`,
          tone: 'urgent',
          icon: ClipboardCheck,
        }]
      : []),
    ...(unreadOfficeMessages > 0
      ? [{
          href: '/messages',
          label: 'Office message',
          title: `${unreadOfficeMessages} unread message${unreadOfficeMessages === 1 ? '' : 's'}`,
          tone: 'urgent',
          icon: MessageCircle,
        }]
      : []),
    ...(urgentAnnouncement
      ? [{
          href: '/updates',
          label: 'Urgent notice',
          title: urgentAnnouncement.title,
          tone: 'urgent',
          icon: Megaphone,
        }]
      : []),
    ...(documentsNeedingSignature.length
      ? [{
          href: '/documents',
          label: 'Signature needed',
          title: `${documentsNeedingSignature.length} document${documentsNeedingSignature.length === 1 ? '' : 's'} waiting`,
          tone: 'attention',
          icon: FileText,
        }]
      : []),
    ...(dueNowInvoices.length
      ? [{
          href: '/invoices',
          label: 'Payment ready',
          title: `$${openBalance.toFixed(2)} due now`,
          tone: 'attention',
          icon: ReceiptText,
        }]
      : []),
    ...(activeMaintenance.length
      ? [{
          href: '/maintenance',
          label: 'Maintenance',
          title: maintenanceHeadline,
          tone: 'attention',
          icon: Wrench,
        }]
      : []),
    ...(nextDinner
      ? [{
          href: dinnerSignupHref(nextDinner.date),
          label: 'Saturday dinner',
          title: `${nextDinner.month} ${nextDinner.day}: ${nextDinner.menu}`,
          tone: 'good',
          icon: Soup,
        }]
      : []),
    ...(nextEvent
      ? [{
          href: '/calendar',
          label: 'Next event',
          title: `${nextEvent.title} · ${formatDate(nextEvent.event_date)}`,
          tone: 'good',
          icon: CalendarDays,
        }]
      : []),
  ].slice(0, 5)
  const camperCockpitItems = [
    ...activeSiteCare.slice(0, 2).map((notice) => ({
      href: '#site-care',
      label: 'Site care',
      title: notice.title,
      detail: notice.message,
      status: notice.status,
      tone: notice.priority === 'Important' ? 'red' : 'gold',
      icon: ClipboardCheck,
    })),
    ...dueNowInvoices.slice(0, 2).map((invoice) => ({
      href: '/invoices',
      label: 'Billing',
      title: `$${Number(invoice.total_due || 0).toFixed(2)} open invoice`,
      detail: `Due ${formatDate(invoice.due_date)}. Open it to see the full itemized breakdown.`,
      status: 'Needs review',
      tone: 'gold',
      icon: ReceiptText,
    })),
    ...documentsNeedingSignature.slice(0, 2).map((document) => ({
      href: '/documents',
      label: 'Documents',
      title: document.title || document.name || 'Document waiting',
      detail: 'The office has a document waiting for your review or signature.',
      status: 'Action needed',
      tone: 'gold',
      icon: FileText,
    })),
    ...activePumpOutRequests.slice(0, 2).map(() => ({
      href: '/portal#pump-out',
      label: 'Pump-out',
      title: 'Pump-out request received',
      detail: camperPumpOutStatus(activePumpOutRequests[0]).detail,
      status: camperPumpOutStatus(activePumpOutRequests[0]).label,
      tone: 'red',
      icon: Droplets,
    })),
    ...activeMaintenance.slice(0, 2).map((ticket) => ({
      href: '/maintenance',
      label: 'Maintenance',
      title: ticket.title || 'Maintenance request',
      detail: camperMaintenanceStatus(ticket).detail,
      status: camperMaintenanceStatus(ticket).label,
      tone: ticket.admin_approved ? 'blue' : 'orange',
      icon: Wrench,
    })),
    ...officePendingMessages.slice(0, 2).map((message) => ({
      href: '/messages',
      label: 'Office inbox',
      title: 'Message sent to office',
      detail: message.body || 'Your message is waiting for the office to review.',
      status: 'Waiting on office',
      tone: 'blue',
      icon: MessageCircle,
    })),
    ...(unreadOfficeMessages > 0
      ? [{
          href: '/messages',
          label: 'Office reply',
          title: `${unreadOfficeMessages} unread office message${unreadOfficeMessages === 1 ? '' : 's'}`,
          detail: 'The office replied. Open your inbox when you have a minute.',
          status: 'New reply',
          tone: 'red',
          icon: MessageCircle,
        }]
      : []),
  ].slice(0, 8)
  const completedCamperSignals = [
    latestMaintenance?.status === 'Completed' ? 'Latest maintenance request completed' : '',
    pumpOutRequests.some((request) => request.status === 'completed' || request.billed_at) ? 'Recent pump-out completed or moved to billing' : '',
    !dueNowInvoices.length ? 'No payment due now' : '',
    !documentsNeedingSignature.length ? 'Documents caught up' : '',
  ].filter(Boolean)
  const mobileMoreNeedsAttention = documentsNeedingSignature.length > 0 || alerts.length > 0
  const pumpNeedsAttention = activePumpOutRequests.length > 0
  const availablePumpOutLots = Array.from(new Set(
    [
      camper?.lot_number,
      ...pumpOutServiceLots,
      ...authorizedBillingAccounts.map((account) => account?.lot_number),
    ]
      .map((lot) => String(lot || '').trim().toUpperCase())
      .filter(Boolean)
  ))
  const activeSelectedPumpOutRequests = activePumpOutRequests.filter(
    (request) => String(request.lot_number || '').trim().toUpperCase() === String(selectedPumpLot || camper?.lot_number || '').trim().toUpperCase()
  )
  const displayedPumpOutFee = getSewerPumpOutFeeForLot(selectedPumpLot || camper?.lot_number, 10)
  const selectedPumpBillingLot = pumpOutServiceAccounts.find(
    (account) => String(account.serviceLot).trim().toUpperCase() === String(selectedPumpLot || camper?.lot_number || '').trim().toUpperCase()
  )?.billingLot || selectedPumpLot || camper?.lot_number
  const selectedPumpBillingAccount = [camper, ...authorizedBillingAccounts].find(
    (account) => String(account?.lot_number || '').trim().toUpperCase() === String(selectedPumpBillingLot || '').trim().toUpperCase()
  )
  const selectedPumpBillingName = `${selectedPumpBillingAccount?.first_name || ''} ${selectedPumpBillingAccount?.last_name || ''}`.trim()
  function pumpOutAccountFirstName(lot: string) {
    return String([camper, ...authorizedBillingAccounts].find(
      (account) => String(account?.lot_number || '').trim().toUpperCase() === String(lot).trim().toUpperCase()
    )?.first_name || '').trim()
  }
  function pumpOutAccountName(lot: string) {
    const account = [camper, ...authorizedBillingAccounts].find(
      (candidate) => String(candidate?.lot_number || '').trim().toUpperCase() === String(lot).trim().toUpperCase()
    )
    return `${account?.first_name || ''} ${account?.last_name || ''}`.trim()
  }
  function openPumpOutChooser() {
    setSelectedPumpLot(availablePumpOutLots.length === 1 ? availablePumpOutLots[0] : '')
    setShowPumpConfirm(true)
  }
  const campgroundToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())
  const showThanksgivingFeature = campgroundToday <= '2026-11-07'

  return (
    <main className="camper-portal-page">
      <div className="portal-shell">
        {loadError && (
          <div className="portal-load-warning" role="alert">
            <span>{loadError}</span>
            <button type="button" onClick={() => window.location.reload()}>Try again</button>
          </div>
        )}
        {extrasError && (
          <div className="portal-load-warning" role="status">
            <span>{extrasError}</span>
          </div>
        )}
        <header className="portal-premium-header">
          <div className="portal-premium-brandline">
            <a href="/portal"><img src="/bur-oaks-logo.png" alt="Bur Oaks Campground" /><span><strong>Bur Oaks Campground</strong><small>Camper Portal</small></span></a>
            <button type="button" onClick={handleLogout}><LogOut size={17} /><span>Sign out</span></button>
          </div>
          <div className="portal-premium-welcome">
            <div><small>{formatFriendlyToday()}</small><h1>Welcome back, {welcomeNames}.</h1></div>
            <span>LOT {camper?.lot_number || '—'}</span>
          </div>
          <div className="portal-premium-season"><span aria-hidden="true">{seasonalTheme.symbol}</span><strong>{seasonalTheme.label}</strong><small>{seasonalTheme.detail}</small></div>
        </header>

        {winterParty && (
          <section className="portal-nye-rsvp" id="winter-party-rsvp" aria-labelledby="winter-party-rsvp-title">
            <div className="portal-nye-rsvp-heading">
              {lowDataMode ? <span aria-hidden="true"><PartyPopper size={28} /></span> : (
                <a className="portal-winter-flyer" href={sickOfWinterEvent.flyer} target="_blank" rel="noreferrer">
                  <img src={sickOfWinterEvent.flyer} width={1169} height={1280} alt={sickOfWinterEvent.flyerAlt} />
                </a>
              )}
              <div>
                <small>SATURDAY · JANUARY 30</small>
                <h2 id="winter-party-rsvp-title">{winterParty.title}</h2>
                <p>Pampered Chef at 11 AM, dinner at 5 PM, and Unbroken from 7 to 11 PM.</p>
              </div>
            </div>
            <div className="portal-nye-rsvp-actions" role="group" aria-label="Choose your Sick of Winter Party RSVP">
              <button
                type="button"
                className={winterPartyResponse === 'Going' ? 'selected' : ''}
                disabled={Boolean(eventRsvpSaving)}
                aria-pressed={winterPartyResponse === 'Going'}
                onClick={() => saveEventRsvp(String(winterParty.id), 'Going')}
              >
                <CheckCircle2 size={19} /> Going
              </button>
              <button
                type="button"
                className={winterPartyResponse === 'Maybe' ? 'selected' : ''}
                disabled={Boolean(eventRsvpSaving)}
                aria-pressed={winterPartyResponse === 'Maybe'}
                onClick={() => saveEventRsvp(String(winterParty.id), 'Maybe')}
              >
                Maybe
              </button>
              <button
                type="button"
                className={`decline ${winterPartyResponse === 'Not Going' ? 'selected' : ''}`}
                disabled={Boolean(eventRsvpSaving)}
                aria-pressed={winterPartyResponse === 'Not Going'}
                onClick={() => saveEventRsvp(String(winterParty.id), 'Not Going')}
              >
                Can’t make it
              </button>
            </div>
            <div className="portal-nye-rsvp-foot">
              <p role="status" aria-live="polite">
                {eventRsvpSaving === String(winterParty.id)
                  ? 'Saving your RSVP…'
                  : eventRsvpMessage || (winterPartyResponse
                    ? `Your RSVP is saved: ${winterPartyResponse === 'Not Going' ? 'Can’t make it' : winterPartyResponse}.`
                    : 'Tap once to RSVP. You can change your answer anytime.')}
              </p>
              <a href="/calendar#winter-party">See event details <ArrowRight size={15} /></a>
            </div>
          </section>
        )}

        <section className={`portal-data-saver ${lowDataMode ? 'active' : ''}`} aria-label="Portal data use">
          <div>
            <strong>{lowDataMode ? 'Data saver is on' : 'Full portal is on'}</strong>
            <span>{lowDataMode ? 'Account tasks and campground notices stay available; weather, flyers, birthdays, and extra imagery are paused.' : 'Turn on data saver when the campground connection is slow.'}</span>
          </div>
          <button type="button" aria-pressed={lowDataMode} onClick={toggleLowDataMode}>{lowDataMode ? 'Show full portal' : 'Use less data'}</button>
        </section>

        {showThanksgivingFeature && (
          <a className="portal-thanksgiving-feature" href="/thanksgiving">
            <span className="portal-thanksgiving-icon"><UtensilsCrossed size={29} /></span>
            <span className="portal-thanksgiving-copy">
              <small>OUR BIGGEST MEAL OF THE YEAR · NOVEMBER 7</small>
              <strong>Bur Oaks Thanksgiving</strong>
              <span>Anthony has the turkeys. RSVP and claim one food dish for our last big meal of the season.</span>
            </span>
            <span className="portal-thanksgiving-action">Open Thanksgiving signup <ArrowRight size={18} /></span>
          </a>
        )}

        <section className="portal-home-console" aria-labelledby="portal-home-console-heading">
          <div className="portal-premium-status"><i /> Portal services operating normally</div>

          <div className="portal-home-account-strip">
            <a href="/invoices">
              <small>Balance</small>
              <strong>${balanceWindowTotal.toFixed(2)}</strong>
              <span>{dueNowInvoices.length && upcomingBalanceWindowCount
                ? `${dueNowInvoices.length} due now · ${upcomingBalanceWindowCount} coming within 15 days`
                : dueNowInvoices.length
                  ? `${dueNowInvoices.length} invoice${dueNowInvoices.length === 1 ? '' : 's'} due now`
                  : upcomingBalanceWindowCount
                    ? `${upcomingBalanceWindowCount} invoice${upcomingBalanceWindowCount === 1 ? '' : 's'} due within 15 days`
                    : 'No payment due within 15 days'}</span>
            </a>
            <a href={nextPaymentHref}>
              <small>Next payment</small>
              <strong>{nextOwnedOpenInvoice?.due_date ? formatDate(nextOwnedOpenInvoice.due_date) : 'Nothing scheduled'}</strong>
              <span>{nextOwnedOpenInvoice ? `$${totalInvoiceBalance([nextOwnedOpenInvoice]).toFixed(2)} remaining` : 'Your account is clear'}</span>
            </a>
            <a href="/site">
              <small>Site status</small>
              <strong>Active</strong>
              <span>Lot {camper?.lot_number || '—'}</span>
            </a>
          </div>

          <div className="portal-premium-section-title">
            <h2 id="portal-home-console-heading">Needs your attention</h2>
            <span>{urgentCount ? `${urgentCount} item${urgentCount === 1 ? '' : 's'}` : 'All caught up'}</span>
          </div>
          {camperCockpitItems.length ? (
            <div className="portal-premium-priority-list">
              {camperCockpitItems.slice(0, 2).map((item) => {
                const Icon = item.icon
                return <a href={item.href} key={`${item.label}-${item.title}`}><span><Icon size={20} /></span><div><strong>{item.title}</strong><small>{item.detail}</small></div><ChevronRight size={18} /></a>
              })}
            </div>
          ) : (
            <div className="portal-premium-all-clear"><CheckCircle2 size={20} /><span><strong>Nothing needs your attention</strong><small>Your account and requests are current.</small></span></div>
          )}

          <div className="portal-premium-section-title"><h2>Your account</h2><span>Everything in one place</span></div>
          <div className="portal-home-shortcuts portal-premium-account-list">
            <a href={scheduledRentHref}><ReceiptText size={19} /><span><strong>Invoices & payments</strong><small>{nextScheduledRentLabel || 'See lot rent due dates, balances, and receipts'}</small></span><ChevronRight size={17} /></a>
            <a href="/messages"><MessageCircle size={19} /><span><strong>Office messages</strong><small>{unreadOfficeMessages ? `${unreadOfficeMessages} unread repl${unreadOfficeMessages === 1 ? 'y' : 'ies'}` : 'No unread replies'}</small></span><ChevronRight size={17} /></a>
            <a className="portal-community-home-link" href="/campground-community"><UsersRound size={19} /><span><strong>Campground Messenger</strong><small>Posts, photos, conversations, and replies</small></span><span className="portal-home-community-arrow"><CommunityUnreadBadge syncHomeScreen={false} /><ChevronRight size={17} /></span></a>
            <a href="/maintenance"><Wrench size={19} /><span><strong>Maintenance & services</strong><small>{activeMaintenance.length ? `${activeMaintenance.length} active request${activeMaintenance.length === 1 ? '' : 's'}` : 'Requests, status, and history'}</small></span><ChevronRight size={17} /></a>
          </div>

          <button className="portal-premium-pump" type="button" onClick={openPumpOutChooser} disabled={requestingPump}>
            <span><Droplets size={23} /></span><div><small>ONE-TOUCH SERVICE</small><strong>{activePumpOutRequests.length ? 'Pump-out already requested' : 'Request a pump-out'}</strong><em>{activePumpOutRequests.length ? 'Your lot is on the office list' : `$${displayedPumpOutFee.toFixed(2)} added after confirmation`}</em></div><ArrowRight size={19} />
          </button>
          {pumpMessage && <p className="portal-premium-pump-status" role="status" aria-live="polite">{pumpMessage}</p>}

          <div className="portal-premium-section-title"><h2>Around the campground</h2></div>
          <div className="portal-premium-around">
            <a href="/calendar"><CalendarDays size={21} /><span><small>NEXT EVENT{nextEvent?.event_date ? ` · ${formatDate(nextEvent.event_date)}` : ''}</small><strong>{nextEvent?.title || 'Open the campground calendar'}</strong></span><ChevronRight size={17} /></a>
            <a href={dinnerSignupHref(nextDinner?.date)}><Soup size={21} /><span><small>NEXT SATURDAY DINNER</small><strong>{nextDinner?.menu || 'View dinner schedule'}</strong></span><ChevronRight size={17} /></a>
          </div>


        </section>

        <details className="portal-all-tools" id="portal-all-tools">
          <summary><span><Sparkles size={18} /><strong>All camper tools and details</strong><small>Weather, events, dinners, birthdays, documents, electric, profile, and more</small></span><ChevronRight size={19} /></summary>
          <div className="portal-all-tools-content">
        <AppBadgePermission label="your portal alerts" />

        {urgentAnnouncement && (
          <a className="portal-urgent-announcement" href="/updates" aria-label={`Urgent campground announcement: ${urgentAnnouncement.title}`}>
            <span className="portal-urgent-announcement-icon" aria-hidden="true">
              <Megaphone size={24} />
            </span>
            <span className="portal-urgent-announcement-copy">
              <small>URGENT CAMPGROUND ANNOUNCEMENT</small>
              <strong>{urgentAnnouncement.title}</strong>
              <span>{urgentAnnouncement.message}</span>
            </span>
            <span className="portal-urgent-announcement-action">
              Read full update <ArrowRight size={18} />
            </span>
          </a>
        )}

        {nextDinner && (
          <section className="portal-dinner-spotlight" aria-labelledby="portal-dinner-spotlight-title">
            <span className="portal-dinner-spotlight-icon" aria-hidden="true"><Soup size={31} /></span>
            <div className="portal-dinner-spotlight-copy">
              <small>THIS SATURDAY AT {dinnerTimeLabel(nextDinner)}</small>
              <h2 id="portal-dinner-spotlight-title">{nextDinner.menu}</h2>
              <p>
                Saturday dinner is coming up. Tell us how many are coming and
                <strong>{nextDinner.date === thanksgivingDinnerDate ? ' claim one Thanksgiving food item.' : ' choose the side or dessert you’re bringing.'}</strong>
              </p>
              {nextDinner.theme && <em>{nextDinner.theme}</em>}
            </div>
            <a href={dinnerSignupHref(nextDinner.date)}>
              RSVP + choose what you’re bringing <ArrowRight size={19} />
            </a>
          </section>
        )}

        {!lowDataMode && officeBirthdayGreetings.map((greeting) => (
          <section className="portal-office-birthday" aria-labelledby={`portal-office-birthday-${greeting.id}`} key={greeting.id}>
            <div className="portal-office-birthday-confetti" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div>
            <span className="portal-office-birthday-icon" aria-hidden="true"><CakeSlice size={30} /></span>
            <div>
              <small>A BIRTHDAY SURPRISE FROM THE OFFICE</small>
              <h2 id={`portal-office-birthday-${greeting.id}`}>Happy Birthday!</h2>
              <p>{greeting.message}</p>
              <strong>With warm wishes from Anthony, Dawn, and the Bur Oaks team.</strong>
            </div>
            <PartyPopper size={38} aria-hidden="true" />
          </section>
        ))}

        {(documentsNeedingSignature.length > 0 || dueNowInvoices.length > 0) && (
          <section className="portal-critical-action" aria-labelledby="portal-critical-action-title">
            <div className="portal-critical-action-heading">
              <span><AlertTriangle size={26} /></span>
              <div>
                <small>ACTION REQUIRED</small>
                <h2 id="portal-critical-action-title">You have something that needs to be completed.</h2>
                <p>Please take care of the item{documentsNeedingSignature.length > 0 && dueNowInvoices.length > 0 ? 's' : ''} below as soon as possible.</p>
              </div>
            </div>
            <div className="portal-critical-action-links">
              {documentsNeedingSignature.length > 0 && (
                <a href="/documents">
                  <FileText size={23} />
                  <span>
                    <small>SIGNATURE REQUIRED</small>
                    <strong>DOCUMENT NEEDS SIGNED · {documentsNeedingSignature.length} document{documentsNeedingSignature.length === 1 ? '' : 's'}</strong>
                    <em>Open, review, and sign now</em>
                  </span>
                  <ArrowRight size={22} />
                </a>
              )}
              {dueNowInvoices.length > 0 && (
                <a href="/invoices">
                  <ReceiptText size={23} />
                  <span>
                    <small>PAYMENT REQUIRED</small>
                    <strong>${openBalance.toFixed(2)} is due now</strong>
                    <em>{dueNowInvoices.length} invoice{dueNowInvoices.length === 1 ? '' : 's'} ready for payment</em>
                  </span>
                  <ArrowRight size={22} />
                </a>
              )}
            </div>
          </section>
        )}

        {!smsPromptDecision && (
          <section className="portal-sms-choice" id="text-alert-choice" aria-labelledby="portal-sms-choice-title">
            <div className="portal-sms-choice-icon" aria-hidden="true">
              <Bell size={25} />
            </div>
            <div className="portal-sms-choice-content">
              <span>IMPORTANT PORTAL SETUP</span>
              <h2 id="portal-sms-choice-title">Don’t miss important Bur Oaks updates.</h2>
              <p>
                Text alerts put <strong>new bill and invoice notifications</strong>, payment reminders,
                office messages, campground announcements, gate and utility notices, maintenance and
                pump-out updates, and urgent weather information on your phone right away. It keeps you
                informed without the back-and-forth of Facebook Messenger.
              </p>
              <p className="portal-sms-choice-each">
                <UsersRound size={17} /> Every person with their own portal login should make their own choice.
              </p>

              <label className="portal-sms-choice-consent">
                <input
                  type="checkbox"
                  checked={smsPromptChecked}
                  onChange={(event) => setSmsPromptChecked(event.target.checked)}
                />
                <span>
                  <strong>I agree to receive Bur Oaks Campground text alerts</strong>
                  <small>
                    By checking this box, I agree to receive recurring, non-marketing SMS messages from
                    Bur Oaks Campground at all mobile phone numbers saved on my household profile about invoices and
                    payment reminders for my site and any family sites I am authorized to pay, documents requiring my signature or that I am authorized to sign, account notices, maintenance and sewer pump-out updates, gate and
                    utility notices, office notices, upcoming event reminders (including Wednesday
                    reminders for events within the next two weeks), safety and weather alerts, and other
                    campground operations notices. Message frequency varies. Message and data rates may apply. Reply
                    HELP for help or STOP to turn off texts only for the number sending STOP. Consent is optional and is not a condition of
                    campground service. I confirm I have permission to enroll each saved household number. <a href="/sms-terms">SMS Terms</a> · <a href="/privacy">Privacy Policy</a>
                  </small>
                </span>
              </label>

              {![camper?.phone, camper?.alternate_phone, camper?.second_profile_phone].some((phone) => String(phone || '').trim()) && (
                <p className="portal-sms-choice-phone">
                  A mobile number is needed first. <a href="/profile">Add your phone number in Profile</a>.
                </p>
              )}

              <div className="portal-sms-choice-actions">
                <button
                  type="button"
                  disabled={!smsPromptChecked || ![camper?.phone, camper?.alternate_phone, camper?.second_profile_phone].some((phone) => String(phone || '').trim()) || smsPromptSaving}
                  onClick={() => saveSmsPromptDecision('accepted')}
                >
                  <Bell size={17} /> {smsPromptSaving ? 'Saving…' : 'Turn on text alerts'}
                </button>
                <button
                  className="secondary"
                  type="button"
                  disabled={smsPromptSaving}
                  onClick={() => saveSmsPromptDecision('declined')}
                >
                  No thanks
                </button>
              </div>
              <small className="portal-sms-choice-note">
                After you choose either option, this notice will leave your homepage. You can change text alerts later in Camper Profile.
              </small>
              {smsPromptMessage && <p className="portal-sms-choice-message">{smsPromptMessage}</p>}
            </div>
          </section>
        )}

        <section className="portal-arrival-card" aria-label="Today at your site">
          <div className="portal-arrival-main">
            <span><Sparkles size={16} /> {formatFriendlyToday()}</span>
            <h2>Lot {camper?.lot_number || '—'} is ready for the weekend.</h2>
            <p>{portalMood}. Weather, billing, documents, dinners, and requests are all gathered here so you do not have to hunt around.</p>
            {unreadOfficeMessages > 0 && (
              <a className="portal-office-message-alert" href="/messages">
                <span><MessageCircle size={17} /> New message from office</span>
                <strong>{unreadOfficeMessages}</strong>
              </a>
            )}
            <div className="portal-arrival-actions">
              <a href={weekendFocus.href}>{weekendFocus.action} <ArrowRight size={16} /></a>
              <a href="/dinners">Saturday dinners</a>
              <a href="/maintenance">Need help?</a>
            </div>
          </div>

          <div className="portal-arrival-status">
            <a href="/invoices" className={dueNowInvoices.length ? 'attention' : 'good'}>
              <small>Open balance</small>
              <strong>${totalOpenBalance.toFixed(2)}</strong>
              <em>{dueNowInvoices.length ? `${dueNowInvoices.length} invoice${dueNowInvoices.length === 1 ? '' : 's'} due now` : nextOwnedOpenInvoice ? `Nothing due now · next ${formatDate(nextOwnedOpenInvoice.due_date)}` : 'Nothing due'}</em>
            </a>
            <a href={scheduledRentHref} className={upcoming30Invoices.length || nextScheduledRent ? 'attention' : 'good'}>
              <small>Next 30 days</small>
              <strong>{upcoming30Invoices.length ? `$${upcoming30Balance.toFixed(2)}` : '$0.00'}</strong>
              <em>{nextUpcomingBill ? `${upcoming30Invoices.length} upcoming · next ${formatDate(nextUpcomingBill.due_date)}` : 'No upcoming posted invoices'}</em>
              {nextScheduledRentLabel && <em>{nextScheduledRentLabel}</em>}
            </a>
            <a href="/documents" className={documentsNeedingSignature.length ? 'attention' : 'good'}>
              <small>Documents</small>
              <strong>{documentsNeedingSignature.length || documents.length}</strong>
              <em>{documentsNeedingSignature.length ? 'Need signature' : 'Ready'}</em>
            </a>
            <a href="/maintenance" className={activeMaintenance.length ? 'attention' : 'good'}>
              <small>Requests</small>
              <strong>{activeMaintenance.length || '0'}</strong>
              <em>{activeMaintenance.length ? latestMaintenanceStatus : 'No active work'}</em>
            </a>
            <a href={dinnerSignupHref(nextDinner?.date)} className="good">
              <small>Next dinner</small>
              <strong>{nextDinner ? `${nextDinner.month} ${nextDinner.day}` : 'Menu'}</strong>
              <em>{nextDinner?.menu || 'View schedule'}</em>
            </a>
          </div>
        </section>

        {activeSiteCare.length > 0 && (
          <section className="portal-site-care" id="site-care" aria-label="Site care notices from the office">
            <div className="portal-site-care-heading">
              <span className="portal-site-care-icon"><Leaf size={25} /></span>
              <div>
                <small>A FRIENDLY NOTE FROM THE OFFICE</small>
                <h2>Let’s keep your site looking its best.</h2>
                <p>These items stay here until they are handled, so you do not have to search through texts.</p>
              </div>
              <span className="portal-site-care-count">{activeSiteCare.length} active</span>
            </div>

            <div className="portal-site-care-list">
              {activeSiteCare.map((notice) => (
                <article className={notice.priority === 'Important' ? 'important' : ''} key={notice.id}>
                  <div className="portal-site-care-notice-top">
                    <span><ClipboardCheck size={18} /></span>
                    <div>
                      <small>{notice.priority === 'Important' ? 'IMPORTANT SITE ITEM' : 'SITE CARE ITEM'}{notice.due_date ? ` · REQUESTED BY ${formatDate(notice.due_date)}` : ''}</small>
                      <h3>{notice.title}</h3>
                    </div>
                    <em>{notice.status}</em>
                  </div>
                  <p>{notice.message}</p>
                  <div className="portal-site-care-actions">
                    {notice.status === 'Open' && (
                      <button type="button" disabled={siteCareUpdating === notice.id} onClick={() => updateSiteCareNotice(notice.id, 'acknowledge')}>
                        <Eye size={16} /> I understand
                      </button>
                    )}
                    {notice.status !== 'Ready for Review' ? (
                      <button className="complete" type="button" disabled={siteCareUpdating === notice.id} onClick={() => updateSiteCareNotice(notice.id, 'ready_for_review')}>
                        <CheckCircle2 size={16} /> This is taken care of
                      </button>
                    ) : (
                      <span><CheckCircle2 size={16} /> Office review requested</span>
                    )}
                  </div>
                </article>
              ))}
            </div>
            {siteCareMessage && <p className="portal-site-care-message">{siteCareMessage}</p>}
          </section>
        )}

        <section className="portal-quick-actions portal-quick-actions-top" aria-label="Camper quick actions">
          <a className={dueNowInvoices.length ? 'attention' : ''} href="/invoices">
            <ReceiptText size={20} />
            <span>
              <small>{dueNowInvoices.length ? 'Payment ready' : 'Billing'}</small>
              <strong>{dueNowInvoices.length ? `$${openBalance.toFixed(2)} due` : 'All clear'}</strong>
            </span>
          </a>
          <a className={documentsNeedingSignature.length ? 'attention' : ''} href="/documents">
            <FileText size={20} />
            <span>
              <small>{documentsNeedingSignature.length ? 'Signature needed' : 'Documents'}</small>
              <strong>{documentsNeedingSignature.length ? `${documentsNeedingSignature.length} waiting` : `${documents.length} available`}</strong>
            </span>
          </a>
          <a href="/maintenance">
            <Wrench size={20} />
            <span>
              <small>Maintenance</small>
              <strong>{activeMaintenance.length ? `${activeMaintenance.length} active` : 'Request help'}</strong>
            </span>
          </a>
          <a className={unreadOfficeMessages > 0 ? 'attention' : ''} href="/messages">
            <MessageCircle size={20} />
            <span>
              <small>{unreadOfficeMessages > 0 ? 'New office message' : 'Chat with the Office'}</small>
              <strong>{unreadOfficeMessages > 0 ? `${unreadOfficeMessages} unread` : 'Contact office'}</strong>
            </span>
          </a>
          <CommunityHomeCard />
          <a className="portal-dinner-action" href={dinnerSignupHref(upcomingDinners[0]?.date)}>
            <Soup size={20} />
            <span>
              <small>Saturday dinner + sides</small>
              <strong>{upcomingDinners[0] ? `${upcomingDinners[0].month} ${upcomingDinners[0].day} · RSVP now` : 'View menu'}</strong>
            </span>
          </a>
        </section>

        {!lowDataMode && <section className="portal-birthday-club" aria-label={`${birthdayBoard.monthName} camper birthdays`}>
          <div className="portal-birthday-confetti" aria-hidden="true">
            <i /><i /><i /><i /><i /><i />
          </div>
          <div className="portal-birthday-heading">
            <span className="portal-birthday-icon"><CakeSlice size={27} /></span>
            <div>
              <small>BUR OAKS BIRTHDAY CLUB</small>
              <h2>{birthdayBoard.monthName} birthdays</h2>
              <p>A little campground cheer for the neighbors celebrating this month.</p>
            </div>
            <PartyPopper size={32} />
          </div>

          {birthdayBoard.birthdays.length ? (
            <div className="portal-birthday-grid">
              {birthdayBoard.birthdays.map((birthday) => {
                const wishKey = `${birthday.recipientCamperId}:${birthday.profile}`
                const isSending = birthdaySending === wishKey

                return (
                  <article className={birthday.isToday ? 'today' : ''} key={wishKey}>
                    <div className="portal-birthday-date">
                      <small>{birthdayBoard.monthName.slice(0, 3)}</small>
                      <strong>{birthday.day}</strong>
                    </div>
                    <div className="portal-birthday-person">
                      <small>{birthday.isToday ? 'CELEBRATING TODAY!' : 'BIRTHDAY COMING UP'}</small>
                      <strong>{birthday.name}</strong>
                      <span>{birthday.lotNumber ? `Lot ${birthday.lotNumber}` : 'Bur Oaks camper'}</span>
                      {birthday.wishCount > 0 && (
                        <em><Gift size={13} /> {birthday.wishCount} birthday wish{birthday.wishCount === 1 ? '' : 'es'}</em>
                      )}
                    </div>
                    {birthday.isMine ? (
                      <span className="portal-birthday-own">
                        <Sparkles size={16} /> That’s you!
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={birthday.sentByMe || isSending || Boolean(birthdaySending)}
                        onClick={() => sendBirthdayWish(birthday)}
                      >
                        {birthday.sentByMe ? <CheckCircle2 size={16} /> : <Gift size={16} />}
                        {isSending ? 'Sending…' : birthday.sentByMe ? 'Wish sent' : 'Send birthday cheer'}
                      </button>
                    )}
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="portal-birthday-empty">
              <Gift size={25} />
              <div>
                <strong>No birthdays have been shared for {birthdayBoard.monthName} yet.</strong>
                <p>Add yours in your camper profile and choose to join the birthday board.</p>
              </div>
              <a href="/profile">Add my birthday <ArrowRight size={16} /></a>
            </div>
          )}

          {birthdayMessage && <p className="portal-birthday-message">{birthdayMessage}</p>}
          {!birthdayBoard.setupRequired && (
            <div className="portal-birthday-privacy">
              <ShieldCheck size={14} /> Birth years stay private. Only month, day, first name, last initial, and lot are shared.
            </div>
          )}
        </section>}

        {!onboardingComplete && (
          <section className="portal-start-here" aria-label="Start here checklist">
            <div className="portal-start-copy">
              <span><Sparkles size={16} /> START HERE</span>
              <h2>Let’s get your portal fully ready.</h2>
              <p>
                Complete these quick setup items once. When everything is checked off,
                this guide disappears and your portal stays clean.
              </p>
              <div className="portal-start-meter">
                <strong>{completedTasks} of {firstLoginTasks.length}</strong>
                <span><i style={{ width: `${Math.round((completedTasks / firstLoginTasks.length) * 100)}%` }} /></span>
              </div>
            </div>

            <div className="portal-start-list">
              {firstLoginTasks.map((task) => (
                <a href={task.href} className={task.complete ? 'done' : 'todo'} key={task.label}>
                  {task.complete ? <CheckCircle2 size={18} /> : <ArrowRight size={18} />}
                  <span>
                    <strong>{task.label}</strong>
                    <small>{task.detail}</small>
                  </span>
                </a>
              ))}
            </div>
          </section>
        )}

        <section className={camperCockpitItems.length ? 'portal-cockpit active' : 'portal-cockpit'} aria-label="My Bur Oaks cockpit">
          <div className="portal-cockpit-top">
            <div>
              <span><Gauge size={16} /> MY BUR OAKS COCKPIT</span>
              <h2>{camperCockpitItems.length ? 'Here is what is moving for your site.' : 'Everything looks caught up.'}</h2>
              <p>
                Pump-outs, maintenance, billing, documents, and office messages show here so you can see what is requested, waiting, or completed.
              </p>
            </div>
            <div className="portal-cockpit-orb">
              <strong>{camperCockpitItems.length || 'OK'}</strong>
              <small>{camperCockpitItems.length ? 'live items' : 'all clear'}</small>
            </div>
          </div>

          {camperCockpitItems.length ? (
            <div className="portal-cockpit-grid">
              {camperCockpitItems.map((item, index) => {
                const Icon = item.icon

                return (
                  <a className={`portal-cockpit-card ${item.tone}`} href={item.href} key={`${item.label}-${item.title}-${index}`}>
                    <span><Icon size={19} /></span>
                    <div>
                      <small>{item.label}</small>
                      <strong>{item.title}</strong>
                      <p>{item.detail}</p>
                    </div>
                    <em>{item.status}</em>
                  </a>
                )
              })}
            </div>
          ) : (
            <div className="portal-cockpit-clear">
              <ShieldCheck size={24} />
              <strong>No open requests or loose ends.</strong>
              <p>If you request a pump-out, submit maintenance, send the office a message, or get a new invoice, it will appear here automatically.</p>
            </div>
          )}

          {completedCamperSignals.length > 0 && (
            <div className="portal-cockpit-completed">
              <span><CheckCircle2 size={16} /> Completed / caught up</span>
              {completedCamperSignals.slice(0, 4).map((signal) => (
                <small key={signal}>{signal}</small>
              ))}
            </div>
          )}
        </section>

        <details className="portal-dashboard-drawer">
          <summary>
            <span><Gauge size={18} /> More status details</span>
            <small>What’s new and the campground pulse</small>
            <ChevronRight size={18} />
          </summary>
          <div className="portal-dashboard-drawer-content">
        <section className="portal-command-center" aria-label="What is new at Bur Oaks">
          <div className="portal-command-heading">
            <div>
              <span><Bell size={16} /> WHAT’S NEW</span>
              <h2>Your quick check before you head out.</h2>
            </div>
            <a href="/messages">Message office <ArrowRight size={16} /></a>
          </div>

          <div className="portal-command-grid">
            {whatIsNew.length === 0 ? (
              <article className="portal-command-item good">
                <CheckCircle2 size={20} />
                <span>
                  <small>All clear</small>
                  <strong>No new action items right now</strong>
                </span>
              </article>
            ) : (
              whatIsNew.map((item) => {
                const Icon = item.icon

                return (
                  <a className={`portal-command-item ${item.tone}`} href={item.href} key={`${item.label}-${item.title}`}>
                    <Icon size={20} />
                    <span>
                      <small>{item.label}</small>
                      <strong>{item.title}</strong>
                    </span>
                    <ChevronRight size={18} />
                  </a>
                )
              })
            )}
          </div>
        </section>

        <section className="portal-pulse-card" aria-label="Campground pulse">
          <div>
            <span><Sparkles size={16} /> CAMPGROUND PULSE</span>
            <h2>What’s happening around Bur Oaks.</h2>
          </div>
          <div className="portal-pulse-grid">
            {campgroundPulse.map((item) => {
              const Icon = item.icon

              return (
                <a href={item.href} key={item.label}>
                  <Icon size={20} />
                  <small>{item.label}</small>
                  <strong>{item.value}</strong>
                  <em>{item.detail}</em>
                </a>
              )
            })}
          </div>
        </section>
          </div>
        </details>

        <section className="portal-pumpout-alert">
          <div>
            <span><Droplets size={18} /> SEWER PUMP-OUT</span>
            <h2>Need your sewer pumped?</h2>
            <p>{availablePumpOutLots.length > 1
              ? 'Choose the campsite that needs service. Each charge goes to that campsite’s authorized billing account.'
              : `Tap the red button and the office will add you to the pump-out list. A $${displayedPumpOutFee.toFixed(2)} charge is added to your next electric bill.`}</p>
            {pumpMessage && <small>{pumpMessage}</small>}
          </div>
          <div className="portal-pumpout-actions">
            {availablePumpOutLots.map((lot) => (
              <button
                type="button"
                key={lot}
                onClick={() => { setSelectedPumpLot(lot); setShowPumpConfirm(true) }}
                disabled={requestingPump}
              >
                {requestingPump
                  ? 'Sending…'
                  : availablePumpOutLots.length > 1
                    ? `Pump Lot ${lot}${pumpOutAccountFirstName(lot) ? ` — ${pumpOutAccountFirstName(lot)}` : ''}`
                    : 'Request pump-out'}
              </button>
            ))}
          </div>
        </section>

        <div id="weather">
          {!lowDataMode && <PortalWeather />}
        </div>

        <section className="portal-weekend-planner">
          <div className="portal-planner-main">
            <span><Sparkles size={16} /> WEEKEND PLANNER</span>
            <h2>{weekendFocus.title}</h2>
            <p>{weekendFocus.detail}</p>
            <div className="portal-planner-actions">
              <a href={weekendFocus.href}>{weekendFocus.action} <ArrowRight size={16} /></a>
              <a href="/site">Open My Site</a>
            </div>

            {upcomingDinners.length > 0 && (
              <div className="portal-planner-dinners">
                <div>
                  <Soup size={16} />
                  <span>Saturday dinner</span>
                </div>
                {upcomingDinners.map((dinner) => (
                  <a href={dinnerSignupHref(dinner.date)} key={dinner.id}>
                    <small>{dinner.month} {dinner.day} · {dinnerTimeShortLabel(dinner)}</small>
                    <strong>{dinner.menu}</strong>
                    {dinner.theme && <em>{dinner.theme}</em>}
                  </a>
                ))}
              </div>
            )}
          </div>

          <div className="portal-readiness-stack">
            {siteReadiness.map((item) => (
              <article className={item.complete ? 'complete' : 'attention'} key={item.label}>
                <span>{item.complete ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}</span>
                <div>
                  <small>{item.label}</small>
                  <strong>{item.value}</strong>
                </div>
              </article>
            ))}
          </div>

          <aside className="portal-next-best">
            <ShieldCheck size={24} />
            <div>
              <small>Campground concierge</small>
              <strong>{nextEvent ? nextEvent.title : 'No event posted yet'}</strong>
              <p>{nextEvent ? `${formatDate(nextEvent.event_date)} · RSVP and see event details.` : 'Check back for the next Bur Oaks event.'}</p>
            </div>
            <a href="/calendar">Events</a>
          </aside>
        </section>

        {!lowDataMode && <EventFlyerShowcase context="portal" limit={4} />}

        <details className="portal-dashboard-drawer portal-account-drawer">
          <summary>
            <span><ClipboardCheck size={18} /> More account details</span>
            <small>Weekend brief, checklist, electric, and account snapshot</small>
            <ChevronRight size={18} />
          </summary>
          <div className="portal-dashboard-drawer-content">
        <section className="portal-weekend-brief">
          <div className="portal-section-heading">
            <div>
              <span>THIS WEEKEND AT BUR OAKS</span>
              <h2>A quick glance before you pack the cooler</h2>
            </div>
            <a href="/calendar">See all events <ArrowRight size={16} /></a>
          </div>

          <div className="portal-weekend-brief-grid">
            <article>
              <CalendarDays size={22} />
              <small>Next event</small>
              <strong>{nextEvent?.title || 'Nothing posted yet'}</strong>
              <p>{nextEvent ? `${formatDate(nextEvent.event_date)} · RSVP from the calendar.` : 'The next campground event will show here as soon as it is posted.'}</p>
            </article>

            <article>
              <Megaphone size={22} />
              <small>Latest note</small>
              <strong>{latestAnnouncement?.title || 'No new announcements'}</strong>
              <p>{latestAnnouncement?.message || 'Important campground updates will appear right here.'}</p>
            </article>

            <article>
              <Wrench size={22} />
              <small>Site check</small>
              <strong>{maintenanceHeadline}</strong>
              <p>{maintenanceDetail}</p>
            </article>
          </div>
        </section>

        <section className="portal-today-panel">
          <div className="portal-section-heading">
            <div>
              <span>TODAY AT BUR OAKS</span>
              <h2>Your quick campground check-in</h2>
            </div>
            <em>{completedTasks} of {firstLoginTasks.length} launch items complete</em>
          </div>

          <div className="portal-today-grid">
            <a className={`portal-today-card ${documentsNeedingSignature.length ? 'needs-attention' : 'complete'}`} href="/documents">
              <span>{documentsNeedingSignature.length ? <AlertTriangle size={22} /> : <CheckCircle2 size={22} />}</span>
              <small>Documents</small>
              <strong>{documentsNeedingSignature.length ? `${documentsNeedingSignature.length} need signature` : 'All caught up'}</strong>
              <p>{documentsNeedingSignature.length ? 'Review and sign assigned leases or renewals.' : 'No documents need your signature right now.'}</p>
            </a>

            <a className={`portal-today-card ${dueNowInvoices.length ? 'needs-attention' : 'complete'}`} href="/invoices">
              <span>{dueNowInvoices.length ? <CircleDollarSign size={22} /> : <CheckCircle2 size={22} />}</span>
              <small>Payments</small>
              <strong>{dueNowInvoices.length ? `$${openBalance.toFixed(2)} due` : 'Balance clear'}</strong>
              <p>{dueNowInvoices.length ? `${dueNowInvoices.length} invoice${dueNowInvoices.length === 1 ? '' : 's'} due now.` : 'No invoices are due right now.'}</p>
            </a>

            <a className="portal-today-card" href="/maintenance">
              <span><Wrench size={22} /></span>
              <small>Maintenance</small>
              <strong>{maintenanceHeadline}</strong>
              <p>{latestMaintenance ? maintenanceDetail : 'Submit a request if something needs attention.'}</p>
            </a>

            <a className="portal-today-card" href="/profile">
              <span><ClipboardCheck size={22} /></span>
              <small>Profile</small>
              <strong>{profileCompletion}% complete</strong>
              <p>Keep contact, emergency, vehicle, and golf cart information current.</p>
            </a>
          </div>

          <div className="portal-launch-checklist">
            {firstLoginTasks.map((task) => (
              <a href={task.href} className={task.complete ? 'done' : ''} key={task.label}>
                {task.complete ? <CheckCircle2 size={16} /> : <span />}
                {task.label}
              </a>
            ))}
          </div>
        </section>

        <section className="portal-snapshot" aria-label="Account overview">
          <a href="/invoices" className="portal-snapshot-item">
            <span className="portal-snapshot-icon green">
              <CircleDollarSign size={22} />
            </span>
            <span>
              <small>Open balance</small>
              <strong>${totalOpenBalance.toFixed(2)}</strong>
              <em>{dueNowInvoices.length} invoice{dueNowInvoices.length === 1 ? '' : 's'} due now</em>
            </span>
          </a>

          <a href="/electric" className="portal-snapshot-item">
            <span className="portal-snapshot-icon blue">
              <Gauge size={22} />
            </span>
            <span>
              <small>Latest electric</small>
              <strong>${Number(latestElectric?.amount_due || 0).toFixed(2)}</strong>
              <em>{latestElectric?.kwh_used || 0} kWh used</em>
            </span>
          </a>

          <a href="/calendar" className="portal-snapshot-item">
            <span className="portal-snapshot-icon gold">
              <CalendarDays size={22} />
            </span>
            <span>
              <small>Next event</small>
              <strong>{nextEvent?.title || 'Nothing scheduled'}</strong>
              <em>{nextEvent ? formatDate(nextEvent.event_date) : 'Check back soon'}</em>
            </span>
          </a>

          <a href="/documents" className="portal-snapshot-item">
            <span className="portal-snapshot-icon plum">
              <FileText size={22} />
            </span>
            <span>
              <small>Documents</small>
              <strong>{documentsNeedingSignature.length || documents.length}</strong>
              <em>{documentsNeedingSignature.length ? 'Need signature' : 'Available in your portal'}</em>
            </span>
          </a>
        </section>
          </div>
        </details>

        <div className="portal-content-grid">
          <section className="portal-panel portal-services-panel" id="portal-services">
            <div className="portal-section-heading">
              <div>
                <span>YOUR STAY</span>
                <h2>What can we help with?</h2>
              </div>
            </div>

            <div className="portal-service-grid">
              {serviceLinks.map((service) => {
                const Icon = service.icon

                return (
                  <a className="portal-service-card" href={service.href} key={service.href}>
                    <span className={`portal-service-icon ${service.accent}`}>
                      <Icon size={23} />
                    </span>
                    <span className="portal-service-copy">
                      <strong>{service.title}</strong>
                      <small>{service.description}</small>
                    </span>
                    <ChevronRight className="portal-service-arrow" size={20} />
                  </a>
                )
              })}
            </div>
          </section>

          <aside className="portal-panel portal-announcements-panel">
            <div className="portal-section-heading compact">
              <div>
                <span>FROM THE OFFICE</span>
                <h2>Announcements</h2>
              </div>
              <Megaphone size={22} />
            </div>

            {announcements.length === 0 ? (
              <div className="portal-empty-state">
                <Megaphone size={26} />
                <p>No announcements right now.</p>
              </div>
            ) : (
              <div className="portal-feed">
                {[...announcements]
                  .sort((a, b) => Number(Boolean(b.is_urgent)) - Number(Boolean(a.is_urgent)))
                  .map((announcement, index) => (
                  <article className={`${index === 0 ? 'featured' : ''} ${announcement.is_urgent ? 'urgent' : ''}`} key={announcement.id}>
                    {(index === 0 || announcement.is_urgent) && <span className={`portal-new-pill ${announcement.is_urgent ? 'urgent' : ''}`}>{announcement.is_urgent ? 'URGENT' : 'LATEST'}</span>}
                    <h3>{announcement.title}</h3>
                    <p>{announcement.message}</p>
                  </article>
                ))}
              </div>
            )}
            <a className="portal-announcements-center-link" href="/updates">Open all updates and contact the office <ArrowRight size={15} /></a>
          </aside>
        </div>

        <div className="portal-bottom-grid">
          <section className="portal-panel">
            <div className="portal-section-heading compact">
              <div>
                <span>AROUND THE PARK</span>
                <h2>Upcoming events</h2>
              </div>
              <a href="/calendar">Full calendar</a>
            </div>

            {events.length === 0 ? (
              <div className="portal-empty-state horizontal portal-campfire-empty">
                <CalendarDays size={26} />
                <p>The calendar is quiet for the moment — enjoy the peace, or check Saturday dinners.</p>
              </div>
            ) : (
              <div className="portal-event-list">
                {events.map((event) => {
                  const date = new Date(`${event.event_date}T12:00:00`)

                  return (
                    <article key={event.id}>
                      <div className="portal-date-tile">
                        <span>{date.toLocaleDateString('en-US', { month: 'short' })}</span>
                        <strong>{date.getDate()}</strong>
                      </div>
                      <div>
                        <h3>{event.title}</h3>
                        <p>{event.description || 'More details will be shared soon.'}</p>
                        <a className="portal-event-action" href="/calendar">RSVP / details <ArrowRight size={13} /></a>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <section className="portal-panel">
            <div className="portal-section-heading compact">
              <div>
                <span>STAY INFORMED</span>
                <h2>Recent alerts</h2>
              </div>
              <div className="portal-alert-heading-actions">
                {alerts.length > 0 && (
                  <button type="button" onClick={dismissAllPortalAlerts}>
                    Clear all
                  </button>
                )}
                <Bell size={22} />
              </div>
            </div>

            {alerts.length === 0 ? (
              <div className="portal-empty-state horizontal portal-campfire-empty">
                <Bell size={26} />
                <p>You’re all caught up — no recent alerts, no smoke signals, no surprises.</p>
              </div>
            ) : (
              <div className="portal-alert-list">
                {alerts.map((alert) => (
                  <article key={alert.id}>
                    <span className="portal-alert-dot" />
                    <div>
                      <h3>{alert.reminder_type || 'Campground update'}</h3>
                      <p>{alert.message}</p>
                    </div>
                    <button
                      type="button"
                      className="portal-alert-dismiss"
                      onClick={() => dismissPortalAlert(alert.id)}
                    >
                      Clear
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="portal-site-command">
          <div>
            <span><Home size={16} /> MY SITE</span>
            <h2>Lot {camper?.lot_number || '—'} at a glance.</h2>
            <p>One calm place for contact info, second profile details, vehicles, documents, insurance, payments, electric history, and maintenance requests.</p>
          </div>
          <div className="portal-site-command-grid">
            <article><small>Campers</small><strong>{householdName}</strong></article>
            <article><small>Latest electric</small><strong>{latestElectric ? `${latestElectric.kwh_used || 0} kWh` : 'No reading'}</strong></article>
            <article><small>Open balance</small><strong>${totalOpenBalance.toFixed(2)}</strong></article>
            <article><small>Insurance</small><strong>{insuranceOnFile ? 'On file' : 'Optional'}</strong></article>
            <article><small>Text alerts</small><strong>{camper?.sms_opt_in ? 'On' : 'Off'}</strong></article>
            <article><small>Office messages</small><strong>{unreadOfficeMessages ? `${unreadOfficeMessages} unread` : 'Clear'}</strong></article>
          </div>
          <a href="/site">Open My Site <ArrowRight size={16} /></a>
        </section>
          </div>
        </details>

        <footer className="portal-footer">
          <span>Bur Oaks Campground</span>
          <span>
            <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · Lot{' '}
            {camper?.lot_number || '—'} · {householdName}
          </span>
        </footer>

        <nav className="portal-mobile-dock" aria-label="Quick portal navigation">
          <a href="/invoices" className={dueNowInvoices.length ? 'attention' : ''}>
            <ReceiptText size={18} />
            <span>Pay</span>
          </a>
          <button type="button" className={`portal-dock-pump ${pumpNeedsAttention ? 'attention' : ''}`} onClick={openPumpOutChooser} disabled={requestingPump}>
            <Droplets size={18} />
            <span>Pump-out</span>
          </button>
          <a href="/campground-community">
            <UsersRound size={18} />
            <span>Messenger</span>
          </a>
          <a href="/messages" className={unreadOfficeMessages > 0 ? 'attention' : ''}>
            <MessageCircle size={18} />
            <span>Chat</span>
          </a>
          {!lowDataMode && <PortalWeatherDockButton onClick={() => setShowWeatherSheet(true)} />}
        </nav>

        {showPumpConfirm && (
          <div className="portal-mobile-sheet-backdrop" role="dialog" aria-modal="true" aria-label="Confirm sewer pump-out request">
            <section className="portal-mobile-confirm">
              <button className="portal-mobile-sheet-close" type="button" onClick={() => setShowPumpConfirm(false)} aria-label="Close pump-out confirmation">
                <X size={18} />
              </button>
              <span><Droplets size={18} /> Sewer pump-out</span>
              <h2>{availablePumpOutLots.length > 1 && !selectedPumpLot
                ? 'Which lot needs a pump-out?'
                : `Request a pump-out for Lot ${selectedPumpLot || camper?.lot_number || 'your site'}?`}</h2>
              {availablePumpOutLots.length > 1 && (
                <div className="portal-pump-lot-picker" aria-label="Choose a campsite for pump-out service">
                  {availablePumpOutLots.map((lot) => (
                    <button
                      type="button"
                      className={selectedPumpLot === lot ? 'selected' : ''}
                      key={lot}
                      onClick={() => setSelectedPumpLot(lot)}
                    >
                      <span>Lot {lot}</span>
                      <small>{pumpOutAccountName(lot) || 'Authorized campsite'}</small>
                    </button>
                  ))}
                </div>
              )}
              {selectedPumpLot ? (
                <p>The office will add Lot {selectedPumpLot} to the pump-out list. A <strong>{`$${displayedPumpOutFee.toFixed(2)} charge`}</strong> will be added to the next electric bill for Lot {selectedPumpBillingLot || 'the authorized billing account'}{selectedPumpBillingName ? ` (${selectedPumpBillingName})` : ''}.</p>
              ) : (
                <p>Choose Denise’s campsite or the authorized family campsite that needs service.</p>
              )}
              {selectedPumpLot && activeSelectedPumpOutRequests.length > 0 && (
                <em>Lot {selectedPumpLot || camper?.lot_number} already appears to be on the pump-out list. Sending again will not add a duplicate charge.</em>
              )}
              <div>
                <button type="button" onClick={requestSewerPumpOut} disabled={requestingPump || !selectedPumpLot}>
                  {requestingPump ? 'Sending…' : 'Request pump-out'}
                </button>
                <button type="button" onClick={() => setShowPumpConfirm(false)}>
                  Not now
                </button>
              </div>
            </section>
          </div>
        )}

        {showMobileMenu && (
          <div className="portal-mobile-sheet-backdrop" role="dialog" aria-modal="true" aria-label="Camper portal menu">
            <section className="portal-mobile-more-sheet">
              <div className="portal-mobile-more-head">
                <div>
                  <span><Sparkles size={16} /> Portal menu</span>
                  <h2>Where do you want to go?</h2>
                </div>
                <button className="portal-mobile-sheet-close" type="button" onClick={() => setShowMobileMenu(false)} aria-label="Close portal menu">
                  <X size={18} />
                </button>
              </div>

              <div className="portal-mobile-more-alerts">
                <a href="/documents" className={documentsNeedingSignature.length ? 'attention' : ''}>
                  <FileText size={18} />
                  <span>
                    <small>Documents</small>
                    <strong>{documentsNeedingSignature.length ? `${documentsNeedingSignature.length} need signature` : 'All caught up'}</strong>
                  </span>
                </a>
                <a href="/maintenance" className={activeMaintenance.length ? 'attention' : ''}>
                  <Wrench size={18} />
                  <span>
                    <small>Maintenance</small>
                    <strong>{activeMaintenance.length ? `${activeMaintenance.length} active` : 'Request help'}</strong>
                  </span>
                </a>
              </div>

              <div className="portal-mobile-menu-list">
                {serviceLinks.map((service) => {
                  const Icon = service.icon

                  return (
                    <a href={service.href} key={service.href}>
                      <Icon size={18} />
                      <span>
                        <strong>{service.title}</strong>
                        <small>{service.description}</small>
                      </span>
                      <ChevronRight size={16} />
                    </a>
                  )
                })}
              </div>
            </section>
          </div>
        )}

      {showWeatherSheet && !lowDataMode && (
          <div className="portal-mobile-sheet-backdrop portal-weather-sheet-backdrop" role="dialog" aria-modal="true" aria-label="Detailed Bur Oaks weather forecast">
            <section className="portal-weather-sheet">
              <header>
                <div>
                  <span>BUR OAKS WEATHER</span>
                  <h2>Forecast &amp; radar</h2>
                </div>
                <button className="portal-mobile-sheet-close" type="button" onClick={() => setShowWeatherSheet(false)} aria-label="Close weather forecast">
                  <X size={18} />
                </button>
              </header>
              <div className="portal-weather-sheet-scroll">
                <PortalWeather />
              </div>
              <button
                type="button"
                className={`portal-weather-tools-button ${mobileMoreNeedsAttention ? 'attention' : ''}`}
                onClick={() => {
                  setShowWeatherSheet(false)
                  setShowMobileMenu(true)
                }}
              >
                <Sparkles size={17} /> All camper tools
              </button>
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
