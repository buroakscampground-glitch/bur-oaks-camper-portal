import type { SupabaseClient } from '@supabase/supabase-js'
import Stripe from 'stripe'
import { getSiteUrl } from './site-url'
import { sendPaymentReceivedAlert } from './payment-alerts'
import { achExpectedFromStripeEvent } from './ach-expected-date'
import { operationalControlEnabled } from './operational-feature-flags'

const chargeableStatuses = ['open', 'sent', 'overdue']

async function checkoutAlreadyStarted(stripe: Stripe, invoiceId: string) {
  // A Checkout URL can still be in use even when its invoice is open.
  const cutoff = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60
  for await (const session of stripe.checkout.sessions.list({ created: { gte: cutoff }, limit: 100 })) {
    if (session.status !== 'open' && session.status !== 'complete') continue
    const ids = session.metadata?.invoice_ids
    if (session.metadata?.invoice_id === invoiceId || ids?.includes(`"${invoiceId}"`)) return true
  }
  return false
}

export async function chargeInvoiceAutoPay(
  admin: SupabaseClient,
  invoiceId: string,
  dueCredit?: { date: string; remainingDue: number },
) {
  if (!operationalControlEnabled('billingCheckout')) return { charged: false, reason: 'billing_paused' }
  const { data: invoice, error: invoiceError } = await admin.from('invoices')
    .select('id,camper_id,invoice_type,invoice_number,due_date,total_due,status,paid_at,payment_reference')
    .eq('id', invoiceId).maybeSingle()
  if (invoiceError) throw invoiceError
  if (invoice?.status === 'processing') {
    return { charged: false, initiated: true, reason: 'already_processing', message: 'A payment is already processing for this invoice.' }
  }
  if (!invoice || !chargeableStatuses.includes(invoice.status) || invoice.paid_at || invoice.payment_reference) {
    return { charged: false, reason: 'not_open' }
  }
  if (dueCredit && (invoice.due_date !== dueCredit.date || Number(invoice.total_due) !== dueCredit.remainingDue)) {
    return { charged: false, reason: 'invoice_changed' }
  }
  const type = String(invoice.invoice_type || '').toLowerCase()
  const category = type.includes('electric') ? 'electric' : type.includes('rent') ? 'rent' : null
  if (!category) return { charged: false, reason: 'not_eligible' }
  const amount = Math.round(Number(invoice.total_due) * 100)
  if (!Number.isSafeInteger(amount) || amount < 50) return { charged: false, reason: 'invalid_amount' }

  const { data: camper, error: camperError } = await admin.from('campers')
    .select('id,email,is_active').eq('id', invoice.camper_id).maybeSingle()
  if (camperError) throw camperError
  if (!camper?.email || camper.is_active === false) return { charged: false, reason: 'camper_not_found' }
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error('Stripe is not configured.')
  const stripe = new Stripe(key)
  const { data: customers } = await stripe.customers.list({ email: camper.email, limit: 10 })
  const matching = customers.filter(customer => customer.metadata.camper_id === String(camper.id))
  if (matching.length > 1) return { charged: false, reason: 'duplicate_customer_profiles' }
  const customer = matching[0]
  const preference = customer?.metadata.autopay_preference
  const methodId = customer?.invoice_settings.default_payment_method
  if (customer?.metadata.autopay_enabled !== 'true' || (preference !== 'both' && preference !== category) || typeof methodId !== 'string') {
    return { charged: false, reason: 'not_enrolled' }
  }
  const method = await stripe.paymentMethods.retrieve(methodId)
  if (method.type !== 'card' && method.type !== 'us_bank_account') return { charged: false, reason: 'not_eligible' }
  const paymentLabel = method.type === 'card' ? 'AutoPay card' : 'AutoPay ACH'

  // Creating an unconfirmed intent does not move money. Store its reference in
  // the invoice before confirmation so webhooks can reconcile an uncertain result.
  const intent = await stripe.paymentIntents.create({
    amount,
    currency: 'usd',
    customer: customer.id,
    payment_method: methodId,
    receipt_email: camper.email,
    description: `${invoice.invoice_type} - Invoice ${invoice.invoice_number}`,
    metadata: {
      purpose: 'autopay_invoice',
      invoice_id: invoiceId,
      invoice_number: String(invoice.invoice_number),
      camper_id: String(camper.id),
      autopay_payment_method: method.type,
    },
  }, dueCredit ? { idempotencyKey: `credit-autopay-${dueCredit.date}-${invoiceId}` } : undefined)

  if (intent.status === 'canceled') return { charged: false, reason: 'previous_attempt_failed' }

  let claimQuery = admin.from('invoices').update({
    status: 'processing',
    payment_method: paymentLabel,
    payment_reference: intent.id,
  }).eq('id', invoiceId).eq('status', invoice.status).eq('total_due', invoice.total_due)
    .is('paid_at', null).is('payment_reference', null)
  if (dueCredit) claimQuery = claimQuery.eq('due_date', dueCredit.date)
  const { data: claim, error: claimError } = await claimQuery.select('id').maybeSingle()
  if (claimError) throw claimError
  if (!claim) return { charged: false, reason: 'invoice_changed' }

  const restore = async () => {
    const { error } = await admin.from('invoices').update({
      status: invoice.status,
      payment_method: null,
      payment_reference: null,
      ach_expected_date: null,
    }).eq('id', invoiceId).eq('status', 'processing').eq('payment_reference', intent.id)
    if (error) throw error
  }

  let existingCheckout: boolean
  try {
    existingCheckout = await checkoutAlreadyStarted(stripe, invoiceId)
  } catch (error) {
    await restore()
    throw error
  }
  if (existingCheckout) {
    await restore()
    return { charged: false, reason: 'checkout_already_started' }
  }

  let confirmed: Stripe.PaymentIntent
  try {
    confirmed = await stripe.paymentIntents.confirm(intent.id, { off_session: true }, {
      idempotencyKey: `autopay-confirm-${intent.id}`,
    })
  } catch {
    // If Stripe is unreachable, keep the recorded intent and processing fence.
    // Never allow another collection on the assumption that confirmation failed.
    confirmed = await stripe.paymentIntents.retrieve(intent.id)
  }

  if (confirmed.status === 'succeeded') {
    const { data: updated, error } = await admin.from('invoices').update({
      status: 'paid', paid_at: new Date().toISOString(), ach_expected_date: null,
    }).eq('id', invoiceId).eq('status', 'processing').eq('payment_reference', intent.id).select('id')
    if (error) throw error
    if (updated?.length) {
      const alert = await sendPaymentReceivedAlert({
        admin, invoiceIds: [invoiceId], camperId: camper.id, amountPaid: amount / 100,
        paymentType: 'AutoPay', origin: getSiteUrl(),
      })
      return { charged: true, paymentIntentId: intent.id, ...alert }
    }
    return { charged: true, paymentIntentId: intent.id }
  }

  if (confirmed.status === 'processing') {
    if (method.type === 'us_bank_account') {
      const { error } = await admin.from('invoices').update({ ach_expected_date: achExpectedFromStripeEvent(confirmed.created) })
        .eq('id', invoiceId).eq('status', 'processing').eq('payment_reference', intent.id)
      if (error) throw error
    }
    return { charged: false, initiated: true, reason: 'processing', paymentIntentId: intent.id }
  }

  if (confirmed.status !== 'canceled') {
    const canceled = await stripe.paymentIntents.cancel(intent.id)
    if (canceled.status !== 'canceled') throw new Error('AutoPay cancellation could not be verified.')
  }
  await restore()
  return { charged: false, reason: confirmed.status }
}
