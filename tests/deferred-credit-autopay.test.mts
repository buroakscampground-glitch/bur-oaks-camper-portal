import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const compiled = ts.transpileModule(
  readFileSync(new URL('../lib/server-autopay.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } },
).outputText

function fixture(options: { status?: string; enrolled?: boolean; checkout?: boolean; confirm?: string; concurrentChange?: boolean; unreachable?: boolean } = {}) {
  const invoice = {
    id: 'invoice-9', camper_id: 'camper-9', invoice_type: 'Electric + Water/Trash',
    invoice_number: 'ELECTRIC-9', due_date: '2026-12-12', total_due: 180.39,
    status: options.status ?? 'sent', paid_at: null, payment_reference: null,
  }
  const calls: Array<[string, unknown]> = []
  const camper = { id: 'camper-9', email: 'synthetic@example.invalid', is_active: true }

  const stripe = {
    customers: { list: async () => ({ data: [{
      id: 'cus_synthetic',
      metadata: { camper_id: camper.id, autopay_preference: 'electric', autopay_enabled: String(options.enrolled !== false) },
      invoice_settings: { default_payment_method: 'pm_synthetic' },
    }] }) },
    paymentMethods: { retrieve: async () => ({ type: 'card' }) },
    checkout: { sessions: { async *list() {
      if (options.checkout) yield { status: 'open', metadata: { invoice_ids: JSON.stringify([invoice.id]) } }
    } } },
    paymentIntents: {
      create: async (params: { amount: number }) => {
        calls.push(['prepare', params.amount])
        if (options.concurrentChange) invoice.total_due = 80.39
        return { id: 'pi_synthetic' }
      },
      confirm: async () => {
        calls.push(['confirm', invoice.status])
        if (options.unreachable) throw Error('Confirmation timeout')
        return { status: options.confirm ?? 'succeeded' }
      },
      retrieve: async () => { throw Error('Stripe unavailable') },
      cancel: async () => ({ status: 'canceled' }),
    },
  }
  const admin = { from(table: string) {
    let values: Record<string, unknown> | undefined
    const filters: Array<[string, unknown]> = []
    function result() {
      if (table === 'campers') return { data: camper }
      const record: Record<string, unknown> = { ...invoice }
      if (!filters.every(([key, value]) => record[key] === value)) return { data: null }
      if (values) Object.assign(invoice, values)
      return { data: values ? [{ id: invoice.id }] : record }
    }
    const query = {
      update(data: Record<string, unknown>) { values = data; return query },
      select() { return query },
      eq(key: string, value: unknown) { filters.push([key, value]); return query },
      is(key: string, value: unknown) { return query.eq(key, value) },
      maybeSingle: async () => result(),
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(resolve(result())) },
    }
    return query
  } }

  const fakeExports: { chargeInvoiceAutoPay?: (client: typeof admin, id: string, dueCredit: { date: string; remainingDue: number }) => Promise<{ charged: boolean; initiated?: boolean; reason?: string }> } = {}
  const dependencies: Record<string, unknown> = {
    stripe: function Stripe() { return stripe },
    './site-url': { getSiteUrl: () => 'https://example.invalid' },
    './payment-alerts': { sendPaymentReceivedAlert: async () => ({}) },
    './ach-expected-date': { achExpectedFromStripeEvent: () => null },
    './operational-feature-flags': { operationalControlEnabled: () => true },
  }
  new Function('exports', 'require', 'process', compiled)(
    fakeExports, (name: string) => dependencies[name], { env: { STRIPE_SECRET_KEY: 'synthetic' } },
  )
  return {
    invoice, calls,
    charge: (remainingDue = 180.39) => fakeExports.chargeInvoiceAutoPay!(admin, invoice.id, { date: invoice.due_date, remainingDue }),
  }
}

test('due-credit AutoPay confirms the $180.39 remainder only after claiming the invoice', async () => {
  const f = fixture()
  assert.equal((await f.charge()).charged, true)
  assert.deepEqual(f.calls, [['prepare', 18039], ['confirm', 'processing']])
  assert.equal(f.invoice.status, 'paid')
  assert.equal((await f.charge()).charged, false)
})

test('an existing checkout, partial payment race, or missing enrollment blocks confirmation', async () => {
  for (const [options, reason] of [
    [{ checkout: true }, 'checkout_already_started'],
    [{ concurrentChange: true }, 'invoice_changed'],
    [{ enrolled: false }, 'not_enrolled'],
  ] as const) {
    const f = fixture(options)
    assert.equal((await f.charge()).reason, reason)
    assert.equal(f.invoice.status, 'sent')
    assert.equal(f.calls.some(([kind]) => kind === 'confirm'), false)
  }
})

test('a confirmed decline reopens the invoice and an uncertain result preserves the payment reference', async () => {
  const failed = fixture({ confirm: 'requires_payment_method' })
  assert.equal((await failed.charge()).charged, false)
  assert.equal(failed.invoice.status, 'sent')
  assert.equal(failed.invoice.payment_reference, null)

  const unknown = fixture({ unreachable: true })
  await assert.rejects(unknown.charge(), /Stripe unavailable/)
  assert.equal(unknown.invoice.status, 'processing')
  assert.equal(unknown.invoice.payment_reference, 'pi_synthetic')
})
