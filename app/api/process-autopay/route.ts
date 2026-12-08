import { NextResponse } from 'next/server'
import { getAuthenticatedContext } from '../../../lib/server-auth'
import { checkRateLimit } from '../../../lib/rate-limit'
import { chargeInvoiceAutoPay } from '../../../lib/server-autopay'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, 'process-autopay', 60, 60_000)
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many AutoPay processing requests.' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfter) } }
    )
  }

  try {
    const context = await getAuthenticatedContext(request)
    if (!context || String(context.camper.role).toLowerCase() !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { invoiceId } = await request.json()
    if (typeof invoiceId !== 'string' || !invoiceId) {
      return NextResponse.json({ error: 'Missing invoice ID.' }, { status: 400 })
    }

    return NextResponse.json(await chargeInvoiceAutoPay(context.admin, invoiceId))
  } catch (error: unknown) {
    console.error('PROCESS AUTOPAY ERROR:', error)
    return NextResponse.json(
      { charged: false, error: 'AutoPay could not be verified. Check the invoice before retrying.' },
      { status: 500 }
    )
  }
}
