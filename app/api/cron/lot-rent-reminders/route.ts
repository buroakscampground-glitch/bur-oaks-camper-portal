import { createHash } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { loadActiveAccountPolicies, type AccountPolicy } from '../../../../lib/account-policies'
import { authorizedContactEmails, loadAuthorizedContactProfiles } from '../../../../lib/authorized-billing'
import type { AuthCamperRecord } from '../../../../lib/auth-account-match'
import { loadCamperLotRentSchedules, rentScheduleReminderDays, type LotRentScheduleEntry } from '../../../../lib/camper-lot-rent-schedule'
import { consentedCamperSmsPhones } from '../../../../lib/camper-sms'
import { isOperationalCamper } from '../../../../lib/camper-records'
import { withCronFailureAlert } from '../../../../lib/cron-failure-alert'
import { invoiceEmailProviderStatus, sendScheduledLotRentEmail } from '../../../../lib/invoice-emailing'
import { todayInCentral } from '../../../../lib/invoice-reminder-schedule'
import { camperTextWithLink, portalSmsUrl } from '../../../../lib/portal-sms-links'
import { addMonthsToDate } from '../../../../lib/renewal-rent-schedule'
import { isTwilioConfigured, sendTwilioSms } from '../../../../lib/twilio-sms'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

const billingPath = '/invoices#lot-rent-schedule'

async function sendOnce(
  client: SupabaseClient,
  keyParts: string[],
  today: string,
  channel: 'email' | 'sms',
  send: () => Promise<{ sent: boolean }>,
) {
  const key = createHash('sha256').update(JSON.stringify(keyParts)).digest('hex')
  const { data, error } = await client.from('scheduled_reports')
    .insert({ report_key: `lot-rent-${channel}-${key}`, report_date: today, status: 'running' })
    .select('id')
    .single()
  if (error?.code === '23505') return 'duplicate'
  if (error) throw error

  let sent: boolean
  try {
    sent = (await send()).sent
  } catch {
    sent = false
  }
  const completedAt = new Date().toISOString()
  const { error: recordError } = await client.from('scheduled_reports').update({
    status: sent ? 'sent' : 'failed',
    item_count: Number(sent),
    error_message: sent ? null : `The ${channel} provider did not confirm the reminder was sent.`,
    completed_at: completedAt,
    updated_at: completedAt,
  }).eq('id', data.id)
  if (recordError) throw recordError
  return sent ? 'sent' : 'failed'
}

async function remindCamper(
  client: SupabaseClient,
  camper: AuthCamperRecord,
  entries: LotRentScheduleEntry[],
  today: string,
  policies: AccountPolicy[],
) {
  const reminders = entries.filter((entry) =>
    entry.status === 'scheduled' && rentScheduleReminderDays(entry.dueDate, today) !== null)
  if (!reminders.length) return []

  const contacts = await loadAuthorizedContactProfiles(client, camper, policies)
  const emails = invoiceEmailProviderStatus().configured ? authorizedContactEmails(contacts) : []
  const phones = new Map<string, string>()
  if (isTwilioConfigured()) {
    for (const contact of contacts) {
      for (const phone of await consentedCamperSmsPhones(client, contact)) {
        if (!phones.has(phone)) phones.set(phone, contact.id)
      }
    }
  }

  const lot = String(camper.lot_number || '')
  const deliveries: Array<Promise<'sent' | 'duplicate' | 'failed'>> = []
  for (const { amount, dueDate } of reminders) {
    const amountLabel = amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
    const [year, month, day] = dueDate.split('-')
    const message = `Lot ${lot} rent: ${amountLabel} scheduled for ${month}/${day}/${year}.`
    const body = camperTextWithLink({ message, path: '/invoices', linkLabel: 'View', compact: true })
    for (const email of emails) {
      deliveries.push(sendOnce(client, [camper.id, dueDate, email], today, 'email', () =>
        sendScheduledLotRentEmail({ to: email, lot, amount, dueDate, url: portalSmsUrl(billingPath) })))
    }
    for (const [phone, camperId] of phones) {
      deliveries.push(sendOnce(client, [camper.id, dueDate, phone], today, 'sms', () =>
        sendTwilioSms({ to: phone, body, client, camperId })))
    }
  }
  return Promise.allSettled(deliveries)
}

async function runCron(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceRoleKey || (!invoiceEmailProviderStatus().configured && !isTwilioConfigured())) {
    return NextResponse.json({ error: 'Lot rent reminder configuration is incomplete.' }, { status: 500 })
  }

  const client = createClient(url, serviceRoleKey)
  const today = todayInCentral()
  const monthStart = `${today.slice(0, 7)}-01`
  const monthLimit = addMonthsToDate(monthStart, 4)
  const policies = await loadActiveAccountPolicies(client, today)
  const counts = { sent: 0, duplicate: 0, failed: 0 }
  const batchSize = 50

  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await client.from('campers')
      .select('id,lot_number,first_name,last_name,rent_payment_plan,email,secondary_email,phone,alternate_phone,second_profile_phone,sms_opt_in,active,role')
      .eq('active', true)
      .order('id')
      .range(offset, offset + batchSize - 1)
    if (error) throw error
    const campers = (data as AuthCamperRecord[]).filter(isOperationalCamper)
    if (campers.length) {
      const ids = campers.map((camper) => camper.id)
      const invoices = await client.from('invoices').select('id,camper_id,invoice_type,due_date,status,subtotal,total_due,late_fee')
        .in('camper_id', ids).ilike('invoice_type', '%rent%').gte('due_date', addMonthsToDate(monthStart, -24)).lt('due_date', monthLimit)
      if (invoices.error) throw invoices.error
      const schedules = await loadCamperLotRentSchedules(client, campers, invoices.data, today, policies)

      for (let index = 0; index < campers.length; index += 6) {
        const outcomes = await Promise.allSettled(campers.slice(index, index + 6).map((camper) =>
          remindCamper(client, camper, schedules.get(camper.id) || [], today, policies)))
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') {
            counts.failed += 1
            continue
          }
          for (const delivery of outcome.value) {
            counts[delivery.status === 'fulfilled' ? delivery.value : 'failed'] += 1
          }
        }
      }
    }
    if (data.length < batchSize) break
  }

  return NextResponse.json({ date: today, ...counts }, { status: counts.failed ? 500 : 200 })
}

export const GET = withCronFailureAlert('lot-rent-reminders', runCron)
