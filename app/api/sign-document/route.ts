import { createHash } from 'crypto'
import { NextResponse } from 'next/server'
import { getAuthenticatedContext } from '../../../lib/server-auth'
import { checkRateLimit } from '../../../lib/rate-limit'
import { loadAuthorizedDocumentCamper } from '../../../lib/authorized-billing'
import { continueSignedRenewalRentSchedule } from '../../../lib/renewal-rent-schedule-service'
import { isRenewalDocument, renewalDocumentHasRequiredDetails } from '../../../lib/renewal-document-readiness'
import { finalizeStoredPersonalizedRenewal, loadStoredRenewalPayments } from '../../../lib/signed-renewal-document'

const consentText =
  'I reviewed and agree to this document. I agree to use electronic records and understand that typing my full legal name and selecting Sign Document Securely is my electronic signature and shows my intent to sign this document.'

function getIpAddress(request: Request) {
  const forwardedFor = request.headers.get('x-forwarded-for')
  if (forwardedFor) return forwardedFor.split(',')[0]?.trim() || null
  return request.headers.get('x-real-ip') || null
}

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, 'sign-document', 10, 60_000)

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many signing attempts. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfter) } }
    )
  }

  try {
    const context = await getAuthenticatedContext(request)

    if (!context) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { documentId, typedName, consentAccepted, renewalDecision } = await request.json()
    const cleanName = String(typedName || '').trim().replace(/\s+/g, ' ')

    if (!documentId || typeof documentId !== 'string') {
      return NextResponse.json({ error: 'Missing document.' }, { status: 400 })
    }

    if (!consentAccepted) {
      return NextResponse.json({ error: 'Electronic signature consent is required.' }, { status: 400 })
    }

    if (cleanName.length < 3) {
      return NextResponse.json({ error: 'Please type your full legal name.' }, { status: 400 })
    }

    const { data: document, error: documentError } = await context.admin
      .from('documents')
      .select('*')
      .eq('id', documentId)
      .single()

    const isOwnDocument = document && String(document.camper_id) === String(context.camper.id)
    const delegatedCamper = document && !isOwnDocument
      ? await loadAuthorizedDocumentCamper(context.admin, context.user.email, document.camper_id)
      : null

    if (documentError || !document || (!isOwnDocument && !delegatedCamper)) {
      return NextResponse.json({ error: 'Document not found.' }, { status: 404 })
    }

    const requiresTwoSignatures = document.requires_two_signatures === true
    const currentUserEmail = String(context.user.email || '').trim().toLowerCase()
    const firstSignerEmail = String(document.signed_email || '').trim().toLowerCase()
    const secondSignerEmail = String(document.second_signed_email || '').trim().toLowerCase()

    if (document.signature_status === 'signed') {
      return NextResponse.json({ error: 'This document has already been signed.' }, { status: 409 })
    }

    if (firstSignerEmail === currentUserEmail || secondSignerEmail === currentUserEmail) {
      return NextResponse.json({ error: 'You have already signed this document.' }, { status: 409 })
    }

    let renewalTerms = ''
    const isRenewal = isRenewalDocument(document)
    if (isRenewal) {
      if (renewalDecision !== 'renew') {
        return NextResponse.json({ error: 'Select Yes to confirm that you are renewing this site before signing.' }, { status: 400 })
      }

      const { data: renewal, error: renewalError } = await context.admin
        .from('season_renewals')
        .select('id,lot_number,contract_start_date,contract_end_date,status,annual_rent,rent_payment_plan')
        .eq('camper_id', document.camper_id)
        .eq('renewal_document_id', document.id)
        .maybeSingle()

      if (renewalError || !renewalDocumentHasRequiredDetails(renewal)) {
        const { data: existingNotice } = await context.admin
          .from('admin_notifications')
          .select('id')
          .eq('type', 'renewal_document_incomplete')
          .eq('source_table', 'documents')
          .eq('source_id', document.id)
          .is('read_at', null)
          .limit(1)
          .maybeSingle()

        if (!existingNotice) {
          await context.admin.from('admin_notifications').insert({
            type: 'renewal_document_incomplete',
            title: 'Renewal form needs correction',
            message: 'A camper tried to sign this renewal, but required campsite or contract information is missing. Correct the renewal before sending another reminder.',
            camper_id: document.camper_id,
            source_table: 'documents',
            source_id: document.id,
          })
        }

        return NextResponse.json({
          error: 'This renewal is missing required campsite information. The office has been notified and must correct it before you sign.',
        }, { status: 409 })
      }

      const readyRenewal = renewal!
      let signedPaymentTerms
      try {
        signedPaymentTerms = await loadStoredRenewalPayments(context.admin, document.file_url)
      } catch {
        return NextResponse.json({ error: 'The payment dates on this renewal could not be verified. Please try again or contact the office.' }, { status: 409 })
      }
      if (signedPaymentTerms && (signedPaymentTerms.contractEnd !== readyRenewal.contract_end_date ||
        signedPaymentTerms.plan !== readyRenewal.rent_payment_plan ||
        signedPaymentTerms.annualRent !== Number(readyRenewal.annual_rent))) {
        return NextResponse.json({ error: 'The renewal terms changed after this form was prepared. The office needs to review the form before you sign.' }, { status: 409 })
      }
      renewalTerms = JSON.stringify({
        decision: 'renew',
        renewalId: readyRenewal.id,
        lotNumber: readyRenewal.lot_number,
        contractStartDate: readyRenewal.contract_start_date || null,
        contractEndDate: readyRenewal.contract_end_date,
        annualRent: Number(readyRenewal.annual_rent),
        rentPaymentPlan: readyRenewal.rent_payment_plan,
        status: readyRenewal.status || null,
        ...(signedPaymentTerms ? { rentPayments: signedPaymentTerms.payments } : {}),
      })
    }

    const signedAt = new Date().toISOString()
    const signatureIp = getIpAddress(request)
    const signatureUserAgent = request.headers.get('user-agent')
    const signaturePayload = [
      document.id,
      document.camper_id,
      document.document_name,
      document.document_type,
      document.file_url,
      context.user.id,
      context.user.email,
      cleanName,
      signedAt,
      signatureIp || '',
      signatureUserAgent || '',
      consentText,
      renewalTerms,
    ].join('|')

    const signatureRecordHash = createHash('sha256').update(signaturePayload).digest('hex')
    const { data: signatureRows, error: updateError } = await context.admin.rpc(
      'record_document_signature_atomic',
      {
        p_document_id: document.id,
        p_camper_id: document.camper_id,
        p_user_id: context.user.id,
        p_email: context.user.email,
        p_name: cleanName,
        p_signed_at: signedAt,
        p_ip: signatureIp,
        p_user_agent: signatureUserAgent,
        p_consent: consentText,
        p_record_hash: signatureRecordHash,
      }
    )

    if (updateError) {
      const conflict = updateError.code === '23505'
      return NextResponse.json(
        { error: conflict ? updateError.message : 'Unable to record the signature safely. Please try again.' },
        { status: conflict ? 409 : updateError.code === 'P0002' ? 404 : 500 }
      )
    }

    const signatureResult = Array.isArray(signatureRows) ? signatureRows[0] : signatureRows
    const nextSignatureStatus = signatureResult?.result_status || 'signed'
    const signedSlot = signatureResult?.signed_slot || 'first'
    let renewalRentSchedule: Awaited<ReturnType<typeof continueSignedRenewalRentSchedule>> | null = null

    if (nextSignatureStatus === 'signed') {
      if (isRenewal) {
        await context.admin
          .from('admin_notifications')
          .update({ read_at: signedAt })
          .eq('type', 'renewal_document_incomplete')
          .eq('source_table', 'documents')
          .eq('source_id', document.id)
          .is('read_at', null)
      }

      if (isRenewal && /personalized renewal/i.test(String(document.document_name || ''))) {
        try {
          await finalizeStoredPersonalizedRenewal({
            client: context.admin,
            fileUrl: document.file_url,
            signerName: cleanName,
            signedAt,
          })
        } catch (pdfError: any) {
          await context.admin.from('admin_notifications').insert({
            type: 'signed_renewal_pdf_error',
            title: 'Signed renewal PDF needs office review',
            message: `The electronic signature was recorded, but the completed PDF could not be marked: ${String(pdfError?.message || pdfError).slice(0, 1200)}`,
            camper_id: document.camper_id,
            source_table: 'documents',
            source_id: document.id,
          })
        }
      }

      try {
        renewalRentSchedule = await continueSignedRenewalRentSchedule({
          client: context.admin,
          camperId: String(document.camper_id),
          documentId: String(document.id),
          signedAt,
        })
      } catch (scheduleError: any) {
        const scheduleMessage = `Renewal signed, but the lot-rent schedule could not be continued automatically: ${String(scheduleError?.message || scheduleError).slice(0, 1600)}`
        await context.admin
          .from('season_renewals')
          .update({ automation_error: scheduleMessage, last_automation_at: new Date().toISOString() })
          .eq('camper_id', document.camper_id)
          .eq('renewal_document_id', document.id)
        await context.admin.from('admin_notifications').insert({
          type: 'renewal_rent_schedule_error',
          title: `Renewal rent schedule needs office review`,
          message: scheduleMessage,
          camper_id: document.camper_id,
          source_table: 'documents',
          source_id: document.id,
        })
        renewalRentSchedule = { status: 'failed', created: 0, skipped: 0 }
      }
    }

    return NextResponse.json({
      success: true,
      signedAt,
      signatureRecordHash,
      consentText,
      signatureStatus: nextSignatureStatus,
      signedSlot,
      requiresTwoSignatures: signatureResult?.requires_two ?? requiresTwoSignatures,
      renewalRentSchedule,
    })
  } catch (error) {
    console.error('Unable to sign document:', error)
    return NextResponse.json({ error: 'Unable to sign document.' }, { status: 500 })
  }
}
