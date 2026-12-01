import { escapeHtml } from './portal-invite-email'
import { createFinalInvoiceToken } from './final-invoice-token'
import type { InvoiceNoticeKind } from './invoice-reminder-schedule'
import { isNoBillingLot } from './billing-exemptions'
import { authorizedContactEmails, loadAuthorizedContactProfiles } from './authorized-billing'
import { loadActiveAccountPolicies } from './account-policies'

type InvoiceEmailKind = InvoiceNoticeKind

type SendInvoiceEmailOptions = {
  client: SupabaseClient
  invoiceId: string
  kind: InvoiceEmailKind
  automationKey: string
  reminderDate: string
  sentBy?: string | null
}

type InvoiceItemRow = {
  description: string | null
  quantity: number | string | null
  unit_price: number | string | null
  total: number | string | null
}

type InvoiceEmailRow = {
  id: string
  camper_id: string
  invoice_number: string | null
  invoice_type: string | null
  total_due: number | string | null
  late_fee: number | string | null
  due_date: string | null
  status: string | null
  campers: AuthCamperRecord | AuthCamperRecord[] | null
  invoice_items: InvoiceItemRow[] | null
}

type ReminderRecipientRow = { recipient_email: string | null }

type EmailProvider = 'sendgrid' | 'resend'

type EmailPayload = {
  to: string[]
  from: string
  replyTo: string
  subject: string
  html: string
  text: string
}

function money(value: unknown) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  })
}

function prettyDate(value?: string | null) {
  if (!value) return 'soon'
  const date = new Date(`${value}T12:00:00`)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

function invoiceCamper(invoice: InvoiceEmailRow): AuthCamperRecord | null {
  if (Array.isArray(invoice.campers)) return invoice.campers[0] || null
  return invoice.campers || null
}

function cleanEmail(value: unknown) {
  return String(value || '').trim().toLowerCase()
}

function isRealEmail(email: string) {
  return /^\S+@\S+\.\S+$/.test(email) && !email.endsWith('@no-email.buroaks.local') && !email.endsWith('@phone-login.buroakscampground.com')
}

function isResendTestSender(from: string) {
  return /<\s*onboarding@resend\.dev\s*>/i.test(from) || /(^|\s)onboarding@resend\.dev(\s|$)/i.test(from)
}

function parseSender(value: string) {
  const trimmed = value.trim()
  const match = trimmed.match(/^(.*?)<([^>]+)>$/)

  if (match) {
    return {
      name: match[1].trim().replace(/^"|"$/g, '') || undefined,
      email: match[2].trim(),
    }
  }

  return { email: trimmed }
}

function senderEmail(value: string) {
  return parseSender(value).email
}

function invoiceEmailFrom() {
  return (
    process.env.SENDGRID_FROM ||
    process.env.INVOICE_EMAIL_FROM ||
    process.env.CAMPER_MESSAGE_FROM ||
    process.env.PORTAL_INVITE_FROM ||
    process.env.ADMIN_ALERT_FROM ||
    ''
  ).trim()
}

function invoiceEmailReplyTo() {
  return (
    process.env.SENDGRID_REPLY_TO ||
    process.env.INVOICE_EMAIL_REPLY_TO ||
    process.env.CAMPER_MESSAGE_REPLY_TO ||
    process.env.ADMIN_ALERT_REPLY_TO ||
    process.env.PORTAL_INVITE_REPLY_TO ||
    'buroakscampground@gmail.com'
  ).trim()
}

export function invoiceEmailProviderStatus() {
  const from = invoiceEmailFrom()

  if (process.env.SENDGRID_API_KEY) {
    return {
      provider: 'sendgrid' as EmailProvider,
      configured: Boolean(from),
      from,
      replyTo: invoiceEmailReplyTo(),
      reason: from ? '' : 'SENDGRID_FROM or INVOICE_EMAIL_FROM is not configured.',
    }
  }

  if (process.env.RESEND_API_KEY) {
    return {
      provider: 'resend' as EmailProvider,
      configured: Boolean(from) && !isResendTestSender(from),
      from: from || 'Bur Oaks Campground <onboarding@resend.dev>',
      replyTo: invoiceEmailReplyTo(),
      reason:
        !from || isResendTestSender(from)
          ? 'Resend needs a verified sending domain. The current sender is missing or uses the Resend test sender.'
          : '',
    }
  }

  return {
    provider: null,
    configured: false,
    from,
    replyTo: invoiceEmailReplyTo(),
    reason: 'No invoice email provider is configured. Add SENDGRID_API_KEY or RESEND_API_KEY.',
  }
}

async function sendWithSendGrid(payload: EmailPayload) {
  const apiKey = process.env.SENDGRID_API_KEY
  if (!apiKey) return { sent: false, error: 'SENDGRID_API_KEY is not configured.' }

  const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [
        {
          to: payload.to.map((email) => ({ email })),
          subject: payload.subject,
        },
      ],
      from: parseSender(payload.from),
      reply_to: { email: senderEmail(payload.replyTo) },
      content: [
        { type: 'text/plain', value: payload.text },
        { type: 'text/html', value: payload.html },
      ],
    }),
  })

  if (!response.ok) {
    const errorText = await response.text().catch(() => '')
    return {
      sent: false,
      error: errorText || `SendGrid rejected the email with status ${response.status}.`,
    }
  }

  return {
    sent: true,
    providerMessageId: response.headers.get('x-message-id') || null,
  }
}

async function sendWithResend(payload: EmailPayload) {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return { sent: false, error: 'RESEND_API_KEY is not configured.' }

  if (isResendTestSender(payload.from)) {
    return {
      sent: false,
      error: 'Resend needs a verified sending domain. The current sender is the Resend test sender.',
    }
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: payload.from,
      to: payload.to,
      reply_to: payload.replyTo,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    }),
  })

  const result = await response.json().catch(() => ({}))

  if (!response.ok) {
    return {
      sent: false,
      error: result?.message || result?.name || 'Resend rejected the email.',
    }
  }

  return { sent: true, providerMessageId: result?.id || null }
}

async function sendInvoiceEmailPayload(payload: EmailPayload) {
  const status = invoiceEmailProviderStatus()

  if (!status.configured || !status.provider) {
    return { sent: false, provider: status.provider, error: status.reason }
  }

  if (status.provider === 'sendgrid') {
    const result = await sendWithSendGrid(payload)
    return { ...result, provider: 'sendgrid' as EmailProvider }
  }

  const result = await sendWithResend(payload)
  return { ...result, provider: 'resend' as EmailProvider }
}

export async function sendScheduledLotRentEmail({
  to, lot, amount, dueDate, url,
}: {
  to: string
  lot: string
  amount: number
  dueDate: string
  url: string
}) {
  const dateLabel = prettyDate(dueDate)
  const message = `Your ${money(amount)} lot rent installment for Lot ${lot} is scheduled for ${dateLabel}.`
  const detail = 'Once the invoice is posted, your portal will show the balance, any applied credits, and payment options.'
  return sendInvoiceEmailPayload({
    to: [to],
    from: invoiceEmailFrom(),
    replyTo: invoiceEmailReplyTo(),
    subject: `Bur Oaks lot rent reminder for Lot ${lot}`,
    html: `<p>${escapeHtml(message)}</p><p>${detail}</p><p><a href="${escapeHtml(url)}">See upcoming lot rent</a></p>`,
    text: `${message}\n\n${detail}\n\nSee upcoming lot rent: ${url}`,
  })
}

function emailCopy(invoice: InvoiceEmailRow, kind: InvoiceEmailKind) {
  const invoiceNumber = invoice.invoice_number || 'new invoice'
  const total = money(invoice.total_due)
  const due = prettyDate(invoice.due_date)

  if (kind === 'new') {
    return {
      subject: `New Bur Oaks invoice ${invoiceNumber}`,
      heading: 'You have a new invoice.',
      intro: `A new invoice is ready in your Bur Oaks Camper Portal. It is due ${due}.`,
      statusLine: `Amount due: ${total}`,
      reminderType: 'New Invoice',
    }
  }

  if (kind === 'upcoming') {
    return {
      subject: `Upcoming Bur Oaks bill due ${due}`,
      heading: 'You have a bill coming due.',
      intro: `Invoice ${invoiceNumber} is available in your Bur Oaks Camper Portal and is due ${due}.`,
      statusLine: `Amount due: ${total}`,
      reminderType: 'Invoice Coming Due',
    }
  }

  if (kind === 'due_3_days') {
    return {
      subject: `Bur Oaks invoice due in 3 days`,
      heading: 'Your invoice is due in 3 days.',
      intro: `Just a friendly reminder that invoice ${invoiceNumber} is due ${due}.`,
      statusLine: `Amount due: ${total}`,
      reminderType: 'Invoice Due in 3 Days',
    }
  }

  if (kind === 'due_1_day') {
    return {
      subject: `Bur Oaks invoice due tomorrow`,
      heading: 'Your invoice is due tomorrow.',
      intro: `Invoice ${invoiceNumber} is due tomorrow, ${due}.`,
      statusLine: `Amount due: ${total}`,
      reminderType: 'Invoice Due Tomorrow',
    }
  }

  if (kind === 'due_today') {
    return {
      subject: `Bur Oaks invoice due today`,
      heading: 'Your invoice is due today.',
      intro: `Invoice ${invoiceNumber} is due today, ${due}.`,
      statusLine: `Amount due: ${total}`,
      reminderType: 'Invoice Due Today',
    }
  }

  if (kind === 'late_fee_warning') {
    return {
      subject: `Final late-fee warning for Bur Oaks invoice ${invoiceNumber}`,
      heading: 'This is your final late-fee warning.',
      intro: `Invoice ${invoiceNumber} is past due. Please pay today to avoid a late fee tomorrow.`,
      statusLine: `Past due amount: ${total}`,
      reminderType: 'Final Late Fee Warning',
    }
  }

  if (kind === 'late_fee') {
    return {
      subject: `Late fee added to Bur Oaks invoice ${invoiceNumber}`,
      heading: 'A late fee was added to your invoice.',
      intro: `Invoice ${invoiceNumber} is more than five days past due. A late fee of ${money(invoice.late_fee)}—the greater of $20 or 20% of the unpaid balance—has been added.`,
      statusLine: `Updated amount due: ${total}`,
      reminderType: 'Late Fee Added',
    }
  }

  return {
    subject: `Past due Bur Oaks invoice`,
    heading: 'This invoice is past due.',
    intro: `Invoice ${invoiceNumber} was due ${due}. Please review it in your camper portal or contact the office with questions.`,
    statusLine: `Past due amount: ${total}`,
    reminderType: 'Past Due Invoice',
  }
}

function itemRows(items: InvoiceItemRow[]) {
  if (!items.length) return ''

  return items
    .map((item) => {
      const description = item.description || 'Invoice charge'
      const details = [
        Number(item.quantity || 0) > 1 ? `Qty ${item.quantity}` : '',
        Number(item.unit_price || 0) > 0 ? `${money(item.unit_price)} each` : '',
      ]
        .filter(Boolean)
        .join(' · ')

      return `
        <tr>
          <td style="padding:11px 0;border-bottom:1px solid #ede7dc">
            <div style="color:#26382d;font-weight:700;font-size:14px">${escapeHtml(description)}</div>
            ${details ? `<div style="margin-top:3px;color:#728077;font-size:12px">${escapeHtml(details)}</div>` : ''}
          </td>
          <td style="padding:11px 0;border-bottom:1px solid #ede7dc;text-align:right;color:#26382d;font-weight:700">${escapeHtml(money(item.total))}</td>
        </tr>
      `
    })
    .join('')
}

export async function sendInvoiceEmail({
  client,
  invoiceId,
  kind,
  automationKey,
  reminderDate,
  sentBy = 'automation',
}: SendInvoiceEmailOptions) {
  const providerStatus = invoiceEmailProviderStatus()

  if (!providerStatus.configured) {
    return { status: 'skipped', reason: providerStatus.reason }
  }

  const { data: invoice, error: invoiceError } = await client
    .from('invoices')
    .select(`
      id,
      camper_id,
      invoice_number,
      invoice_type,
      total_due,
      late_fee,
      due_date,
      status,
      campers (id, lot_number, first_name, last_name, email, secondary_email, active),
      invoice_items (description, quantity, unit_price, total)
    `)
    .eq('id', invoiceId)
    .single()

  if (invoiceError || !invoice) {
    return { status: 'failed', error: invoiceError?.message || 'Invoice was not found.' }
  }

  const invoiceRow = invoice as InvoiceEmailRow

  const invoiceStatus = String(invoiceRow.status || '').toLowerCase()
  if (invoiceStatus === 'paid' || invoiceStatus === 'processing') {
    return {
      status: 'skipped',
      reason: invoiceStatus === 'paid' ? 'Invoice is already paid.' : 'A payment is already processing.',
    }
  }

  const camper = invoiceCamper(invoiceRow)
  if (!camper) {
    return { status: 'skipped', reason: 'Camper billing record was not found.' }
  }
  const policies = await loadActiveAccountPolicies(client)
  if (isNoBillingLot(camper.lot_number, policies)) {
    return { status: 'skipped', reason: `Lot ${camper.lot_number} has billing disabled.` }
  }

  const isArchivedFinalInvoice = camper.active === false
  if (isArchivedFinalInvoice && kind !== 'new') {
    return { status: 'skipped', reason: 'Archived campers only receive their newly issued final invoice email.' }
  }

  let contactProfiles: AuthCamperRecord[]
  try {
    contactProfiles = await loadAuthorizedContactProfiles(client, camper, policies)
  } catch (error: unknown) {
    return { status: 'failed', error: error instanceof Error ? error.message : 'Authorized billing contacts could not be loaded.' }
  }

  const recipients = authorizedContactEmails(contactProfiles)
  if (recipients.length === 0) {
    return { status: 'skipped', reason: 'No account owner or authorized billing email address is on file.' }
  }

  const { data: existing, error: existingError } = await client
    .from('text_reminders')
    .select('recipient_email')
    .eq('invoice_id', invoiceRow.id)
    .eq('automation_key', automationKey)
    .eq('status', 'sent')

  if (existingError) {
    return { status: 'failed', error: existingError.message }
  }

  const deliveredEmails = new Set(
    ((existing || []) as ReminderRecipientRow[])
      .flatMap((row) => String(row.recipient_email || '').split(','))
      .map(cleanEmail)
      .filter(isRealEmail)
  )
  const pendingRecipients = recipients.filter((email) => !deliveredEmails.has(email))

  if (pendingRecipients.length === 0) {
    return { status: 'skipped', reason: 'Every account owner and authorized billing email already received this invoice reminder stage.' }
  }

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.buroakscampground.com'
  const finalInvoiceToken = isArchivedFinalInvoice
    ? createFinalInvoiceToken(String(invoiceRow.id), String(camper.id))
    : ''
  const actionUrl = isArchivedFinalInvoice
    ? `${siteUrl}/final-invoice/${encodeURIComponent(finalInvoiceToken)}`
    : `${siteUrl}/invoices/${invoiceRow.id}`
  const camperName = `${camper.first_name || ''} ${camper.last_name || ''}`.trim() || 'there'
  const copy = emailCopy(invoiceRow, kind)
  const items = Array.isArray(invoiceRow.invoice_items) ? invoiceRow.invoice_items : []
  const rows = itemRows(items)
  const from = providerStatus.from
  const replyTo = providerStatus.replyTo

  const text = [
    `Hi ${camperName},`,
    '',
    copy.heading,
    copy.intro,
    copy.statusLine,
    Number(invoiceRow.late_fee || 0) > 0 ? `Late fee: ${money(invoiceRow.late_fee)}` : '',
    `Due date: ${prettyDate(invoiceRow.due_date)}`,
    invoiceRow.invoice_number ? `Invoice: ${invoiceRow.invoice_number}` : '',
    camper.lot_number ? `Lot: ${camper.lot_number}` : '',
    '',
    items.length
      ? [
          'Invoice details:',
          ...items.map((item) => `- ${item.description || 'Charge'}: ${money(item.total)}`),
          '',
        ].join('\n')
      : '',
    `View and pay: ${actionUrl}`,
    isArchivedFinalInvoice ? 'This private link opens only this final invoice. Your camper-portal access remains closed.' : '',
    '',
    'If you already paid or have questions, please contact the campground office.',
    'Bur Oaks Campground',
  ]
    .filter(Boolean)
    .join('\n')

  const html = `
    <div style="font-family:Arial,sans-serif;background:#f5f1e8;padding:28px;color:#26382d">
      <div style="max-width:640px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid #e2dccf">
        <div style="background:#214b31;color:#fff;padding:24px 28px">
          <div style="font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#d8c18b;font-weight:700">Bur Oaks Campground</div>
          <h1 style="margin:8px 0 0;font-family:Georgia,serif;font-weight:500">${escapeHtml(copy.heading)}</h1>
        </div>
        <div style="padding:28px">
          <p style="font-size:16px;line-height:1.55;margin-top:0">Hi ${escapeHtml(camperName)},</p>
          <p style="font-size:16px;line-height:1.55">${escapeHtml(copy.intro)}</p>
          <div style="display:grid;gap:8px;margin:18px 0;padding:18px;border-radius:16px;background:#f4f7f1;border:1px solid #e3eadf">
            <div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#718078">Lot</span><strong>${escapeHtml(String(camper.lot_number || '—'))}</strong></div>
            <div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#718078">Invoice</span><strong>${escapeHtml(String(invoiceRow.invoice_number || '—'))}</strong></div>
            <div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#718078">Due date</span><strong>${escapeHtml(prettyDate(invoiceRow.due_date))}</strong></div>
            ${Number(invoiceRow.late_fee || 0) > 0 ? `<div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#718078">Late fee</span><strong>${escapeHtml(money(invoiceRow.late_fee))}</strong></div>` : ''}
            <div style="display:flex;justify-content:space-between;gap:12px"><span style="color:#718078">${escapeHtml(copy.statusLine.split(':')[0])}</span><strong>${escapeHtml(money(invoiceRow.total_due))}</strong></div>
          </div>
          ${
            rows
              ? `<h2 style="margin:20px 0 6px;font-family:Georgia,serif;font-weight:500;color:#26382d">Invoice breakdown</h2><table style="width:100%;border-collapse:collapse;margin-bottom:18px">${rows}</table>`
              : ''
          }
          <a href="${actionUrl}" style="display:inline-block;margin-top:6px;background:#2f5b3b;color:#fff;text-decoration:none;padding:13px 17px;border-radius:12px;font-weight:700">${isArchivedFinalInvoice ? 'View and pay final invoice' : 'View invoice'}</a>
          ${isArchivedFinalInvoice ? '<p style="margin-top:14px;padding:12px;border-radius:12px;background:#f7f0df;color:#5f512d;font-size:13px;line-height:1.5"><strong>Final-billing access only:</strong> This link does not restore access to the camper portal. It automatically closes after online payment or when the office records a manual payment.</p>' : ''}
          <p style="margin-top:18px;color:#69766d;font-size:13px;line-height:1.5">If the button does not work, copy and paste this link into your browser:<br><span style="word-break:break-all">${escapeHtml(actionUrl)}</span></p>
        </div>
      </div>
    </div>
  `

  const result = await sendInvoiceEmailPayload({
    from,
    to: pendingRecipients,
    replyTo,
    subject: copy.subject,
    html,
    text,
  })
  const providerMessageId = 'providerMessageId' in result ? result.providerMessageId : null
  const sent = result.sent

  const message = `${copy.heading} ${copy.intro} ${copy.statusLine} View and pay: ${actionUrl}${isArchivedFinalInvoice ? ' Final-billing access only; camper portal remains closed.' : ''}`
  const logRow = {
    camper_id: camper.id,
    invoice_id: invoiceRow.id,
    reminder_type: `${copy.reminderType} Email`,
    message,
    sent_at: new Date().toISOString(),
    status: sent ? 'sent' : 'failed',
    recipient_phone: null,
    recipient_email: pendingRecipients.join(', '),
    provider: result.provider || providerStatus.provider,
    provider_message_id: sent ? providerMessageId || null : null,
    error_message: sent ? null : result.error || 'Invoice email could not be sent.',
    sent_by: sentBy,
    reminder_date: reminderDate,
    automation_key: automationKey,
  }

  const { error: logError } = await client.from('text_reminders').insert(logRow)

  if (logError?.code === '23505') {
    return { status: 'skipped', reason: 'This invoice email was already handled today.' }
  }

  if (logError) {
    return { status: 'failed', error: logError.message }
  }

  if (!sent) {
    console.error('Invoice email rejected by provider:', {
      provider: result.provider || providerStatus.provider,
      invoiceId,
      error: result.error,
    })
    return { status: 'failed', error: result.error || 'Invoice email could not be sent.' }
  }

  return { status: 'sent', provider: result.provider, providerMessageId, recipients: pendingRecipients.length }
}

export async function sendInvoiceEmailTest(to: string, origin = 'https://www.buroakscampground.com') {
  const status = invoiceEmailProviderStatus()

  if (!status.configured || !status.provider) {
    return { status: 'skipped', reason: status.reason, providerStatus: status }
  }

  const recipient = cleanEmail(to)
  if (!isRealEmail(recipient)) {
    return { status: 'failed', error: 'Enter a real test email address.', providerStatus: status }
  }

  const html = `
    <div style="font-family:Arial,sans-serif;background:#f5f1e8;padding:28px;color:#26382d">
      <div style="max-width:620px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid #e2dccf">
        <div style="background:#214b31;color:#fff;padding:24px 28px">
          <div style="font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#d8c18b;font-weight:700">Bur Oaks Campground</div>
          <h1 style="margin:8px 0 0;font-family:Georgia,serif;font-weight:500">Invoice email test</h1>
        </div>
        <div style="padding:28px">
          <p style="font-size:16px;line-height:1.55;margin-top:0">This is a test of the automatic invoice email system.</p>
          <p style="font-size:16px;line-height:1.55">If you received this, the portal can send invoice notices and reminders through ${escapeHtml(status.provider)}.</p>
          <a href="${origin}/invoices" style="display:inline-block;margin-top:6px;background:#2f5b3b;color:#fff;text-decoration:none;padding:13px 17px;border-radius:12px;font-weight:700">Open camper invoices</a>
        </div>
      </div>
    </div>
  `
  const text = [
    'Bur Oaks Campground invoice email test',
    '',
    'This is a test of the automatic invoice email system.',
    `Provider: ${status.provider}`,
    `Open camper invoices: ${origin}/invoices`,
  ].join('\n')

  const result = await sendInvoiceEmailPayload({
    from: status.from,
    replyTo: status.replyTo,
    to: [recipient],
    subject: 'Bur Oaks invoice email test',
    html,
    text,
  })

  if (!result.sent) {
    return { status: 'failed', error: result.error || 'Invoice email test failed.', providerStatus: status }
  }

  return {
    status: 'sent',
    provider: result.provider,
    providerMessageId: 'providerMessageId' in result ? result.providerMessageId : null,
    providerStatus: status,
  }
}
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AuthCamperRecord } from './auth-account-match'
