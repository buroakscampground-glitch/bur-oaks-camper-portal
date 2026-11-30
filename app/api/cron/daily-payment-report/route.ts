import { createHash } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { withCronFailureAlert } from '../../../../lib/cron-failure-alert'
import { dailyPaymentPrinters, loadDailyPaymentReport, sendDailyPaymentPrint } from '../../../../lib/daily-payment-report'
import { scheduledReportRetryDecision } from '../../../../lib/scheduled-report-retry'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://mzywctpxnpejglnspyqi.supabase.co'

function centralNow() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value || ''
  const date = `${part('year')}-${part('month')}-${part('day')}`
  const previous = new Date(`${date}T12:00:00Z`)
  previous.setUTCDate(previous.getUTCDate() - 1)
  return { date, reportDate: previous.toISOString().slice(0, 10), hour: Number(part('hour')) }
}

async function printForPrinter(
  admin: SupabaseClient,
  email: string,
  current: ReturnType<typeof centralNow>,
  report: Awaited<ReturnType<typeof loadDailyPaymentReport>>,
) {
  const printerId = createHash('sha256').update(email).digest('hex').slice(0, 16)
  const reportKey = `daily-payment-register-printer-${printerId}`
  const reserved = await admin.from('scheduled_reports')
    .insert({ report_key: reportKey, report_date: current.date, status: 'running' })
    .select('id').single()
  let reservation = reserved.data

  if (reserved.error?.code === '23505') {
    const existing = await admin.from('scheduled_reports')
      .select('id,status,office_email_status,printer_email_status')
      .eq('report_key', reportKey).eq('report_date', current.date).single()
    if (existing.error || !existing.data) throw existing.error || new Error('Previous printer attempt could not be verified.')
    const decision = scheduledReportRetryDecision(existing.data, 'The daily payment register already ran for this printer.')
    if (decision.action === 'skip' || !decision.sendPrinter) return 'already-handled'
    const now = new Date().toISOString()
    const reset = await admin.from('scheduled_reports')
      .update({ status: 'running', printer_email_status: null, error_message: null, started_at: now, completed_at: null, updated_at: now })
      .eq('id', existing.data.id).eq('status', existing.data.status).eq('printer_email_status', 'failed')
      .select('id').maybeSingle()
    if (reset.error) throw reset.error
    if (!reset.data) return 'already-handled'
    reservation = reset.data
  } else if (reserved.error) {
    throw reserved.error
  }
  if (!reservation) throw new Error('Unable to reserve the daily payment print.')

  let deliveryStatus = 'skipped'
  let errorMessage: string | null = null
  if (report.rows.length) {
    try {
      const delivery = await sendDailyPaymentPrint(email, report.pdfBytes, current.reportDate, report.rows.length, report.total)
      deliveryStatus = delivery.sent ? 'sent' : 'failed'
      errorMessage = delivery.error || null
    } catch {
      deliveryStatus = 'unknown'
      errorMessage = 'The payment-report result could not be confirmed. Check the office inbox and Epson printer before retrying.'
    }
  }
  const now = new Date().toISOString()
  const recorded = await admin.from('scheduled_reports').update({
    status: deliveryStatus === 'sent' || deliveryStatus === 'skipped' ? 'sent' : 'failed',
    item_count: report.rows.length,
    office_email_status: 'skipped',
    printer_email_status: deliveryStatus,
    error_message: errorMessage?.slice(0, 1500) ?? null,
    completed_at: now,
    updated_at: now,
  }).eq('id', reservation.id)
  if (recorded.error) throw recorded.error
  return deliveryStatus
}

async function runCron(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({ error: 'Cron is not authorized.' }, { status: 401 })
  const current = centralNow()
  if (current.hour !== 7 && current.hour !== 8) return NextResponse.json({ success: true, skipped: true, reason: 'Not the scheduled morning Central window.', current })
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return NextResponse.json({ error: 'Supabase service key is not configured.' }, { status: 500 })
  const admin = createClient(supabaseUrl, key)
  try {
    const report = await loadDailyPaymentReport(admin, current.reportDate)
    const deliveries = await Promise.allSettled(dailyPaymentPrinters().map((email) => printForPrinter(admin, email, current, report)))
    const outcomes = deliveries.map((delivery) => {
      if (delivery.status === 'fulfilled') return delivery.value
      console.error('Could not record daily payment print:', delivery.reason)
      return 'unknown'
    })
    const success = !outcomes.some((status) => status === 'failed' || status === 'unknown')
    return NextResponse.json({ success, reportDate: current.reportDate, itemCount: report.rows.length, outcomes }, { status: success ? 200 : 502 })
  } catch (error) {
    console.error('Could not prepare the daily payment register:', error)
    return NextResponse.json({ error: 'The daily payment register could not be prepared.' }, { status: 500 })
  }
}

export const GET = withCronFailureAlert('daily-payment-report', runCron)
