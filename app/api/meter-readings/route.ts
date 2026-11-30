import { NextResponse } from 'next/server'
import { isOperationalCamper } from '../../../lib/camper-records'
import { displayLotNumber, meterLabelCode, meterLotLabelsMatch, meterLotLabelsShareBase, normalizeLotKey } from '../../../lib/meter-reading'
import {
  buildMonthlyBillingChecklist,
  type MeterBillingCamper,
  type MeterBillingInvoice,
  type MeterBillingLot,
  type MeterBillingSubmission,
} from '../../../lib/meter-billing-checklist'
import { recognizeMeterWithVision } from '../../../lib/meter-vision'
import { checkRateLimit } from '../../../lib/rate-limit'
import { getAuthenticatedContext } from '../../../lib/server-auth'
import { reportOperationalFailure, supportReferenceMessage } from '../../../lib/operational-errors'
import { centralDate } from '../../../lib/celebration-dates'
import { activeMeterRoundKey, meterRoundPhotoPrefix, parseMeterReadingRound, validMeterBillingMonth, type MeterReadingRound } from '../../../lib/meter-reading-round'

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_PHOTO_SIZE = 8 * 1024 * 1024
const allowedRoles = new Set(['admin', 'maintenance'])

type AuthenticatedContext = NonNullable<Awaited<ReturnType<typeof getAuthenticatedContext>>>
type MeterLotRow = MeterBillingLot & { id?: string; lot_number?: unknown }
type MeterCamperRow = MeterBillingCamper
type MeterSubmissionRow = MeterBillingSubmission & Record<string, unknown> & {
  photo_path?: string | null
  captured_by_email?: string | null
}
type MeterSubmissionUpdate = {
  updated_at: string
  reviewed_reading?: number
  reviewed_by?: string | null
  reviewed_at?: string
  status?: string
  invoice_id?: string
}

function requestObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function currentMonthStart() {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

function requestedMonthStart(value: string | null) {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) return currentMonthStart()
  const [year, month] = value.split('-').map(Number)
  if (month < 1 || month > 12) return currentMonthStart()
  return new Date(Date.UTC(year, month - 1, 1)).toISOString()
}

function staffRole(context: Awaited<ReturnType<typeof getAuthenticatedContext>>) {
  return String(context?.camper?.role || '').trim().toLowerCase()
}

async function activeMeterRound(context: AuthenticatedContext) {
  const { data, error } = await context.admin
    .from('app_settings').select('value').eq('key', activeMeterRoundKey).maybeSingle()
  if (error) throw error
  return { value: data?.value ?? null, round: data ? parseMeterReadingRound(data.value) : null }
}

export async function PUT(request: Request) {
  const context = await getAuthenticatedContext(request)
  if (!context || staffRole(context) !== 'admin') {
    return NextResponse.json({ error: 'Admin access is required.' }, { status: 403 })
  }

  const body = requestObject(await request.json().catch(() => ({})))
  const billingMonth = body.billingMonth
  if (!validMeterBillingMonth(billingMonth)) {
    return NextResponse.json({ error: 'Choose a valid billing month.' }, { status: 400 })
  }

  try {
    const active = await activeMeterRound(context)
    if (active.round?.billingMonth === billingMonth) return NextResponse.json({ round: active.round })
    if ((body.expectedRoundId ?? null) !== (active.round?.id ?? null)) {
      return NextResponse.json({ error: 'The active round changed. Refresh before starting another round.' }, { status: 409 })
    }
    const round: MeterReadingRound = { id: crypto.randomUUID(), billingMonth, startedAt: new Date().toISOString() }
    const fields = { value: JSON.stringify(round), updated_at: round.startedAt, updated_by: context.user.email }
    const saved = active.value === null
      ? await context.admin.from('app_settings').insert({ key: activeMeterRoundKey, description: 'Active campground meter reading round', ...fields }).select('key').single()
      : await context.admin.from('app_settings').update(fields).eq('key', activeMeterRoundKey).eq('value', active.value).select('key').maybeSingle()
    if (saved.error?.code === '23505' || !saved.data && !saved.error) {
      return NextResponse.json({ error: 'The active round changed. Refresh before starting another round.' }, { status: 409 })
    }
    if (saved.error) throw saved.error
    return NextResponse.json({ round })
  } catch (error) {
    const requestId = reportOperationalFailure(request, { operation: 'meter-round-start', actorRole: 'admin' }, error)
    return NextResponse.json({ error: supportReferenceMessage('The meter round could not be started.', requestId) }, { status: 500 })
  }
}

function safePhotoType(bytes: ArrayBuffer) {
  const buffer = Buffer.from(bytes)
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { extension: 'jpg', mime: 'image/jpeg' }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { extension: 'png', mime: 'image/png' }
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return { extension: 'webp', mime: 'image/webp' }
  return null
}

async function findSiteCamper(context: AuthenticatedContext, lotNumber: string) {
  const normalizedLot = normalizeLotKey(lotNumber)
  const [{ data: lotRows }, { data: camperRows }] = await Promise.all([
    context.admin.from('lots').select('id,lot_number,meter_number,camper_id'),
    context.admin.from('campers').select('id,first_name,last_name,lot_number,role,active'),
  ])

  const typedLots = (lotRows || []) as MeterLotRow[]
  const typedCampers = (camperRows || []) as MeterCamperRow[]
  const lot = typedLots.find((row) => normalizeLotKey(row.lot_number) === normalizedLot) || null
  const operational = typedCampers.filter((camper) =>
    camper.active !== false &&
    isOperationalCamper(camper) &&
    normalizeLotKey(camper.lot_number) === normalizedLot
  )
  const camper = operational.find((item) => item.id === lot?.camper_id) || operational[0] || null
  const knownLotNumbers = [...typedLots, ...typedCampers].map((row) => row.lot_number)
  return { lot, camper, knownLotNumbers }
}

async function latestReadingForCamper(context: AuthenticatedContext, camperId: string | null | undefined) {
  if (!camperId) return null
  const { data } = await context.admin
    .from('electric_readings')
    .select('current_reading')
    .eq('camper_id', camperId)
    .order('reading_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  const value = Number(data?.current_reading)
  return Number.isFinite(value) ? value : null
}

async function signedSubmission(context: AuthenticatedContext, submission: MeterSubmissionRow) {
  if (!submission?.photo_path) return submission
  const { data } = await context.admin.storage
    .from('meter-reading-photos')
    .createSignedUrl(submission.photo_path, 60 * 30)
  return { ...submission, photo_url: data?.signedUrl || null }
}

export async function GET(request: Request) {
  const context = await getAuthenticatedContext(request)
  const role = staffRole(context)
  if (!context || !allowedRoles.has(role)) {
    return NextResponse.json({ error: 'Staff access is required.' }, { status: 403 })
  }

  const url = new URL(request.url)
  const checklistRequested = url.searchParams.get('checklist') === '1'
  const sitesRequested = url.searchParams.get('sites') === '1'
  const roundQueueRequested = url.searchParams.get('roundQueue') === '1' && role === 'admin'
  let round: MeterReadingRound | null = null
  if (sitesRequested || checklistRequested || roundQueueRequested) {
    try {
      round = (await activeMeterRound(context)).round
    } catch (error) {
      const requestId = reportOperationalFailure(request, { operation: 'meter-round-load', actorRole: role }, error)
      return NextResponse.json({ error: supportReferenceMessage('The meter route could not be verified.', requestId) }, { status: 500 })
    }
  }
  if (checklistRequested) {
    if (role !== 'admin') {
      return NextResponse.json({ error: 'Admin access is required.' }, { status: 403 })
    }

    const requestedMonth = url.searchParams.get('month')
    const checklistRound = requestedMonth && requestedMonth !== round?.billingMonth ? null : round
    const monthStart = requestedMonthStart(checklistRound?.billingMonth ?? requestedMonth)
    const nextMonth = new Date(monthStart)
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
    const submissionsQuery = context.admin
      .from('meter_reading_submissions')
      .select('id,camper_id,lot_number,status,detected_reading,submitted_reading,reviewed_reading,captured_at,invoice_id,ocr_text')
      .neq('status', 'cancelled')
      .order('captured_at', { ascending: false })
    const [lotsResult, campersResult, submissionsResult] = await Promise.all([
      context.admin.from('lots').select('lot_number,meter_number,camper_id'),
      context.admin.from('campers').select('id,first_name,last_name,lot_number,role,active'),
      checklistRound
        ? submissionsQuery.like('photo_path', `${meterRoundPhotoPrefix(checklistRound)}%`)
        : submissionsQuery.gte('captured_at', monthStart).lt('captured_at', nextMonth.toISOString()),
    ])
    const submissions = submissionsResult.data || []
    const invoiceIds = [...new Set(submissions.map((submission) => submission.invoice_id).filter(Boolean))]
    const invoicesQuery = context.admin.from('invoices').select('id,camper_id,status,created_at,paid_at,invoice_type')
    const invoicesResult = checklistRound
      ? invoiceIds.length ? await invoicesQuery.in('id', invoiceIds) : { data: [], error: null }
      : await invoicesQuery.gte('created_at', monthStart).lt('created_at', nextMonth.toISOString()).ilike('invoice_type', '%Electric%')
    if (lotsResult.error || campersResult.error || submissionsResult.error || invoicesResult.error) {
      return NextResponse.json({ error: 'The meter billing checklist could not be verified.' }, { status: 500 })
    }

    const { entries, counts } = buildMonthlyBillingChecklist({
      lots: (lotsResult.data || []) as MeterBillingLot[],
      campers: (campersResult.data || []) as MeterBillingCamper[],
      submissions: submissions as MeterBillingSubmission[],
      invoices: (invoicesResult.data || []) as MeterBillingInvoice[],
      requireLinkedInvoice: Boolean(checklistRound),
    })

    return NextResponse.json({ entries, counts, monthStart, round: checklistRound })
  }

  if (sitesRequested) {
    const captureQuery = context.admin
      .from('meter_reading_submissions')
      .select('id,lot_number,status,detected_reading,submitted_reading,reviewed_reading,captured_at,captured_by_email')
      .neq('status', 'cancelled')
      .order('captured_at', { ascending: false })
    const [lotsResult, campersResult, capturesResult] = await Promise.all([
      context.admin.from('lots').select('lot_number,meter_number,camper_id'),
      context.admin.from('campers').select('id,lot_number,role,active'),
      round
        ? captureQuery.like('photo_path', `${meterRoundPhotoPrefix(round)}%`)
        : captureQuery.gte('captured_at', currentMonthStart()),
    ])
    if (lotsResult.error || campersResult.error || capturesResult.error) {
      return NextResponse.json({ error: 'The meter route could not be verified.' }, { status: 500 })
    }
    const typedLots = (lotsResult.data || []) as MeterLotRow[]
    const typedCampers = (campersResult.data || []) as MeterCamperRow[]
    const typedCapturedRows = (capturesResult.data || []) as MeterSubmissionRow[]
    const capturedByLot = new Map<string, MeterSubmissionRow>()
    for (const row of typedCapturedRows) {
      const key = normalizeLotKey(row.lot_number)
      if (key && !capturedByLot.has(key)) capturedByLot.set(key, row)
    }
    const siteMap = new Map<string, { lot_number: string; meter_number: string | null; captured: MeterSubmissionRow | null }>()
    for (const camper of typedCampers) {
      if (camper.active === false || !isOperationalCamper(camper) || !normalizeLotKey(camper.lot_number)) continue
      const lot = typedLots.find((item) => normalizeLotKey(item.lot_number) === normalizeLotKey(camper.lot_number))
      siteMap.set(normalizeLotKey(camper.lot_number), {
        lot_number: String(camper.lot_number),
        meter_number: lot?.meter_number || null,
        captured: capturedByLot.get(normalizeLotKey(camper.lot_number)) || null,
      })
    }
    const sites = [...siteMap.values()].sort((a, b) =>
      displayLotNumber(a.lot_number).localeCompare(displayLotNumber(b.lot_number), undefined, { numeric: true })
    )
    return NextResponse.json({ sites, monthStart: currentMonthStart(), round })
  }

  const id = String(url.searchParams.get('id') || '').trim()
  let query = context.admin
    .from('meter_reading_submissions')
    .select('*')
    .order('captured_at', { ascending: false })

  if (id) {
    query = query.eq('id', id).limit(1)
    if (role === 'maintenance') query = query.eq('captured_by', context.user.id)
  }
  else if (role === 'maintenance') query = query.eq('captured_by', context.user.id).limit(100)
  else query = query.in('status', ['pending', 'ready', 'retake']).limit(200)
  if (!id && roundQueueRequested && round) query = query.like('photo_path', `${meterRoundPhotoPrefix(round)}%`)

  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const submissions = await Promise.all(((data || []) as MeterSubmissionRow[]).map((item) => signedSubmission(context, item)))
  return NextResponse.json(id ? { submission: submissions[0] || null } : { submissions })
}

export async function POST(request: Request) {
  const limit = await checkRateLimit(request, 'meter-photo', 150, 30 * 60_000)
  if (!limit.allowed) return NextResponse.json({ error: 'Too many meter photos. Please wait and try again.' }, { status: 429 })

  const context = await getAuthenticatedContext(request)
  const role = staffRole(context)
  if (!context || !allowedRoles.has(role)) {
    return NextResponse.json({ error: 'Staff access is required.' }, { status: 403 })
  }

  const form = await request.formData()
  const file = form.get('photo')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Take or choose a meter photo first.' }, { status: 400 })
  if (file.size > MAX_PHOTO_SIZE) return NextResponse.json({ error: 'Meter photos must be 8 MB or smaller.' }, { status: 400 })

  const bytes = await file.arrayBuffer()
  const photoType = safePhotoType(bytes)
  if (!photoType) return NextResponse.json({ error: 'Use a clear JPG, PNG, or WebP meter photo.' }, { status: 400 })

  const analyzeOnly = new URL(request.url).searchParams.get('analyze') === '1'
  let recognition = { reading: null as number | null, rawCandidate: '', visibleLot: null as string | null, confidence: null as number | null, text: '' }
  if (analyzeOnly) {
    try {
      const lotNumber = String(form.get('lotNumber') || '').trim()
      let previousReading: number | null = null
      if (normalizeLotKey(lotNumber)) {
        const { camper } = await findSiteCamper(context, lotNumber)
        previousReading = await latestReadingForCamper(context, camper?.id)
      }
      recognition = await recognizeMeterWithVision(bytes, { lotNumber, previousReading })
    } catch (error) {
      reportOperationalFailure(request, { operation: 'meter-photo-analysis', actorRole: role }, error)
    }
    return NextResponse.json({ recognition })
  }

  const detectedText = String(form.get('detectedReading') || '').trim()
  const confidenceText = String(form.get('ocrConfidence') || '').trim()
  const clientDetected = detectedText ? Number(detectedText) : Number.NaN
  const clientConfidence = confidenceText ? Number(confidenceText) : Number.NaN
  recognition = {
    reading: Number.isFinite(clientDetected) && clientDetected >= 0 ? clientDetected : null,
    rawCandidate: '',
    visibleLot: null,
    confidence: Number.isFinite(clientConfidence) ? clientConfidence : null,
    text: '',
  }

  const lotNumber = String(form.get('lotNumber') || '').trim()
  const routeMode = String(form.get('routeMode') || '') === '1'
  const expectedRoundId = String(form.get('readingRound') || '')
  const submittedText = String(form.get('reading') || '').trim()
  const submittedReading = submittedText ? Number(submittedText) : null
  if (!normalizeLotKey(lotNumber)) return NextResponse.json({ error: 'Choose the meter site first.' }, { status: 400 })
  if (submittedReading !== null && (!Number.isFinite(submittedReading) || submittedReading < 0)) {
    return NextResponse.json({ error: 'Confirm the meter number shown in the photo.' }, { status: 400 })
  }

  const { lot, camper, knownLotNumbers } = await findSiteCamper(context, lotNumber)
  if (!camper) return NextResponse.json({ error: `No active camper billing record was found for Lot ${lotNumber}.` }, { status: 404 })

  let round: MeterReadingRound | null
  let captureSlot = 'first'
  try {
    round = (await activeMeterRound(context)).round
  } catch (error) {
    const requestId = reportOperationalFailure(request, { operation: 'meter-round-verify', actorRole: role }, error)
    return NextResponse.json({ error: supportReferenceMessage('The meter round could not be verified.', requestId) }, { status: 500 })
  }
  if (expectedRoundId !== (round?.id ?? '')) {
    return NextResponse.json({ error: 'The active meter round changed. Reopen Meter Readings and resubmit the photo.' }, { status: 409 })
  }

  if (routeMode || round) {
    const captureQuery = context.admin
      .from('meter_reading_submissions')
      .select('id,lot_number,status,detected_reading,submitted_reading,reviewed_reading,captured_at')
      .order('captured_at', { ascending: false })
    const { data, error } = await (round
      ? captureQuery.like('photo_path', `${meterRoundPhotoPrefix(round)}%`)
      : captureQuery.gte('captured_at', currentMonthStart()))
    if (error) {
      return NextResponse.json({ error: 'Could not verify whether this site already has a photo. Try again.' }, { status: 500 })
    }
    const sitePhotos = ((data || []) as MeterSubmissionRow[]).filter((row) => normalizeLotKey(row.lot_number) === normalizeLotKey(lotNumber))
    const existing = sitePhotos.find((row) => !['cancelled', 'retake'].includes(String(row.status)))
    if (existing) {
      return NextResponse.json({
        error: `Lot ${lotNumber} already has a meter photo for this round.`,
        alreadyCaptured: true,
        submissionId: existing.id,
        submission: existing,
      }, { status: 409 })
    }
    captureSlot = sitePhotos[0]?.id ?? 'first'
  }

  if (recognition.reading === null) {
    try {
      const previousReading = await latestReadingForCamper(context, camper.id)
      recognition = await recognizeMeterWithVision(bytes, { lotNumber, previousReading })
    } catch (visionError) {
      // Never lose a field photo because the reader is temporarily unavailable.
      // Save it for office review, where the same managed reader can be retried.
      reportOperationalFailure(request, { operation: 'meter-photo-analysis-during-save', actorRole: role, identifiers: { lotNumber } }, visionError)
    }
  }

  const lotMatched = recognition.visibleLot
    ? meterLotLabelsMatch(lotNumber, recognition.visibleLot, knownLotNumbers)
    : false
  const relatedFLabel = recognition.visibleLot
    ? meterLotLabelsShareBase(lotNumber, recognition.visibleLot)
    : false
  const lotNeedsReview = routeMode && !lotMatched

  if (routeMode) {
    // Repeated leading letters are the weak point in camera OCR. Preserve a
    // readable F/FF photo for mandatory office review instead of making the
    // field worker retake it. Clearly different campsite labels still fail.
    if (recognition.visibleLot && !lotMatched && !relatedFLabel) {
      return NextResponse.json({
        error: `This photo shows Lot ${recognition.visibleLot}, but the route expected Lot ${lotNumber}. Nothing was saved.`,
        needsRetake: true,
        visibleLot: recognition.visibleLot,
      }, { status: 409 })
    }
  }

  const meterNumber = String(lot?.meter_number || '').trim() || null
  // One object per lot and capture slot makes simultaneous saves safe.
  const photoPath = round
    ? `${meterRoundPhotoPrefix(round)}${normalizeLotKey(lotNumber)}-${captureSlot}`
    : `${normalizeLotKey(lotNumber)}/${Date.now()}-${crypto.randomUUID()}.${photoType.extension}`
  const { error: uploadError } = await context.admin.storage
    .from('meter-reading-photos')
    .upload(photoPath, bytes, { contentType: photoType.mime, upsert: false })
  if (uploadError) {
    if (round && (uploadError.name === 'Duplicate' || /already exists|duplicate/i.test(uploadError.message))) {
      return NextResponse.json({ error: 'A photo for this lot is already being saved. Refresh the route to verify it before trying again.' }, { status: 409 })
    }
    const requestId = reportOperationalFailure(request, { operation: 'meter-photo-upload', actorRole: role, identifiers: { lotNumber } }, uploadError)
    return NextResponse.json({ error: supportReferenceMessage('The meter photo could not be saved.', requestId), requestId }, { status: 500 })
  }

  const { data, error } = await context.admin
    .from('meter_reading_submissions')
    .insert({
      camper_id: camper.id,
      lot_number: lotNumber,
      meter_number: meterNumber,
      meter_code: meterLabelCode(lotNumber, meterNumber),
      photo_path: photoPath,
      detected_reading: recognition.reading,
      submitted_reading: submittedReading,
      ocr_confidence: recognition.confidence,
      ocr_text: recognition.text,
      status: 'pending',
      captured_by: context.user.id,
      captured_by_email: context.user.email || null,
    })
    .select('*')
    .single()

  if (error) {
    await context.admin.storage.from('meter-reading-photos').remove([photoPath])
    const requestId = reportOperationalFailure(request, { operation: 'meter-submission-save', actorRole: role, identifiers: { lotNumber } }, error)
    return NextResponse.json({ error: supportReferenceMessage('The meter reading could not be saved.', requestId), requestId }, { status: 500 })
  }

  return NextResponse.json({
    success: true,
    submission: await signedSubmission(context, data),
    verification: {
      visibleLot: recognition.visibleLot,
      lotMatched,
      lotNeedsReview,
    },
  })
}

export async function DELETE(request: Request) {
  const context = await getAuthenticatedContext(request)
  if (!context || staffRole(context) !== 'admin') {
    return NextResponse.json({ error: 'Admin access is required.' }, { status: 403 })
  }

  const body = requestObject(await request.json().catch(() => ({})))
  const id = String(body.id || '').trim()
  if (!id) return NextResponse.json({ error: 'Meter submission ID is required.' }, { status: 400 })

  const { data: submission, error: findError } = await context.admin
    .from('meter_reading_submissions')
    .select('id,lot_number,photo_path,status,invoice_id')
    .eq('id', id)
    .maybeSingle()
  if (findError) return NextResponse.json({ error: findError.message }, { status: 500 })
  if (!submission) return NextResponse.json({ error: 'This meter photo was already removed.' }, { status: 404 })
  if (submission.status === 'used' || submission.invoice_id) {
    return NextResponse.json({ error: 'This reading has already been used for billing and cannot be deleted here.' }, { status: 409 })
  }

  if (submission.photo_path) {
    const { error: photoError } = await context.admin.storage
      .from('meter-reading-photos')
      .remove([submission.photo_path])
    if (photoError) return NextResponse.json({ error: `The photo could not be removed: ${photoError.message}` }, { status: 500 })
  }

  const { error: deleteError } = await context.admin
    .from('meter_reading_submissions')
    .delete()
    .eq('id', id)
  if (deleteError) return NextResponse.json({ error: deleteError.message }, { status: 500 })

  return NextResponse.json({ success: true, lotNumber: submission.lot_number })
}

export async function PATCH(request: Request) {
  const context = await getAuthenticatedContext(request)
  const role = staffRole(context)
  if (!context || !allowedRoles.has(role)) {
    return NextResponse.json({ error: 'Staff access is required.' }, { status: 403 })
  }

  const body = requestObject(await request.json().catch(() => ({})))
  const id = String(body.id || '').trim()
  if (!id) return NextResponse.json({ error: 'Meter submission ID is required.' }, { status: 400 })

  if (role === 'admin' && body.completeNoUsage === true) {
    const reviewed = Number(body.reviewedReading)
    if (!Number.isFinite(reviewed) || reviewed <= 0) {
      return NextResponse.json({ error: 'Confirm the meter number before completing a no-usage reading.' }, { status: 400 })
    }

    const { data: submission, error: findError } = await context.admin
      .from('meter_reading_submissions')
      .select('*')
      .eq('id', id)
      .maybeSingle()
    if (findError) return NextResponse.json({ error: findError.message }, { status: 500 })
    if (!submission) return NextResponse.json({ error: 'This meter photo was not found.' }, { status: 404 })
    if (submission.invoice_id) return NextResponse.json({ error: 'This meter photo is already connected to an invoice.' }, { status: 409 })

    let ocrData: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(String(submission.ocr_text || '{}'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ocrData = parsed
    } catch {
      ocrData = { original_ocr_text: String(submission.ocr_text || '') }
    }
    if (submission.status === 'used' && ocrData.office_completion === 'no_usage') {
      return NextResponse.json({ success: true, alreadyCompleted: true, submission })
    }
    if (!['pending', 'ready', 'retake'].includes(String(submission.status || ''))) {
      return NextResponse.json({ error: 'This meter photo is no longer waiting for office review.' }, { status: 409 })
    }

    const [{ data: previous, error: previousError }, { data: pumpOuts, error: pumpError }, { data: siteCharges, error: siteChargeError }] = await Promise.all([
      context.admin
        .from('electric_readings')
        .select('id,current_reading,rate_per_kwh,reading_date,invoice_id')
        .eq('camper_id', submission.camper_id)
        .order('reading_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      context.admin
        .from('sewer_pump_out_requests')
        .select('id')
        .eq('camper_id', submission.camper_id)
        .is('billed_at', null)
        .eq('status', 'completed')
        .limit(1),
      context.admin
        .from('site_service_charges')
        .select('id')
        .eq('camper_id', submission.camper_id)
        .is('billed_at', null)
        .is('cancelled_at', null)
        .limit(1),
    ])
    if (previousError || pumpError || siteChargeError) {
      return NextResponse.json({ error: previousError?.message || pumpError?.message || siteChargeError?.message }, { status: 500 })
    }
    if ((pumpOuts || []).length || (siteCharges || []).length) {
      return NextResponse.json({ error: 'This site has another unbilled charge. Continue in Electric Billing so that charge is not missed.' }, { status: 409 })
    }

    const previousReading = Number(previous?.current_reading)
    if (!Number.isFinite(previousReading) || previousReading <= 0) {
      return NextResponse.json({ error: 'No previous meter reading exists. Review this one in Electric Billing before completing it.' }, { status: 409 })
    }
    if (reviewed < previousReading) {
      return NextResponse.json({ error: `The confirmed reading ${reviewed} is below the previous reading ${previousReading}. Check the photo or mark it for retake.` }, { status: 409 })
    }
    if (reviewed > previousReading) {
      return NextResponse.json({ error: `This site used ${reviewed - previousReading} kWh. Continue in Electric Billing instead of marking it no usage.` }, { status: 409 })
    }

    const readingDate = centralDate(new Date(submission.captured_at || Date.now())).iso
    const { data: existingReading, error: existingError } = await context.admin
      .from('electric_readings')
      .select('id,current_reading,kwh_used,invoice_id')
      .eq('camper_id', submission.camper_id)
      .eq('reading_date', readingDate)
      .limit(1)
      .maybeSingle()
    if (existingError) return NextResponse.json({ error: existingError.message }, { status: 500 })
    if (existingReading && !(Number(existingReading.current_reading) === reviewed && Number(existingReading.kwh_used) === 0 && !existingReading.invoice_id)) {
      return NextResponse.json({ error: 'A different electric reading already exists for this site and date.' }, { status: 409 })
    }

    let insertedReadingId = ''
    if (!existingReading) {
      const { data: inserted, error: insertError } = await context.admin
        .from('electric_readings')
        .insert({
          camper_id: submission.camper_id,
          reading_date: readingDate,
          previous_reading: previousReading,
          current_reading: reviewed,
          kwh_used: 0,
          rate_per_kwh: Number(previous?.rate_per_kwh || 0),
          amount_due: 0,
          invoice_id: null,
        })
        .select('id')
        .single()
      if (insertError) return NextResponse.json({ error: insertError.message }, { status: 500 })
      insertedReadingId = inserted.id
    }

    const completedAt = new Date().toISOString()
    const { data: updated, error: updateError } = await context.admin
      .from('meter_reading_submissions')
      .update({
        reviewed_reading: reviewed,
        reviewed_by: context.user.email || null,
        reviewed_at: completedAt,
        status: 'used',
        ocr_text: JSON.stringify({ ...ocrData, office_completion: 'no_usage', no_usage_completed_at: completedAt }),
        updated_at: completedAt,
      })
      .eq('id', id)
      .in('status', ['pending', 'ready', 'retake'])
      .select('*')
      .maybeSingle()
    if (updateError || !updated) {
      if (insertedReadingId) await context.admin.from('electric_readings').delete().eq('id', insertedReadingId)
      return NextResponse.json({ error: updateError?.message || 'This meter photo changed before completion. Refresh and try again.' }, { status: 409 })
    }

    return NextResponse.json({ success: true, submission: updated, previousReading, currentReading: reviewed, invoiceCreated: false })
  }

  if (role === 'admin' && body.reanalyze === true) {
    const { data: submission, error: findError } = await context.admin
      .from('meter_reading_submissions')
      .select('*')
      .eq('id', id)
      .maybeSingle()
    if (findError) return NextResponse.json({ error: findError.message }, { status: 500 })
    if (!submission?.photo_path) return NextResponse.json({ error: 'The meter photo is unavailable.' }, { status: 404 })

    const { data: photo, error: photoError } = await context.admin.storage
      .from('meter-reading-photos')
      .download(submission.photo_path)
    if (photoError || !photo) return NextResponse.json({ error: photoError?.message || 'The meter photo could not be opened.' }, { status: 500 })

    try {
      const previousReading = await latestReadingForCamper(context, submission.camper_id)
      const recognition = await recognizeMeterWithVision(await photo.arrayBuffer(), {
        lotNumber: submission.lot_number,
        previousReading,
      })
      if (recognition.reading === null || recognition.reading <= 0) {
        return NextResponse.json({ error: 'The number could not be read clearly from this photo.' }, { status: 422 })
      }
      const { data: updated, error: updateError } = await context.admin
        .from('meter_reading_submissions')
        .update({
          detected_reading: recognition.reading,
          reviewed_reading: null,
          ocr_confidence: recognition.confidence,
          ocr_text: recognition.text,
          status: 'pending',
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select('*')
        .single()
      if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 })
      return NextResponse.json({ success: true, submission: await signedSubmission(context, updated) })
    } catch (error) {
      const requestId = reportOperationalFailure(request, { operation: 'meter-photo-reanalysis', actorRole: role, identifiers: { submissionId: id } }, error)
      return NextResponse.json({ error: supportReferenceMessage('The meter photo reader could not finish.', requestId), requestId }, { status: 500 })
    }
  }

  const updates: MeterSubmissionUpdate = { updated_at: new Date().toISOString() }
  if (role === 'admin') {
    if (body.reviewedReading !== undefined) {
      const reviewed = Number(body.reviewedReading)
      if (!Number.isFinite(reviewed) || reviewed < 0) return NextResponse.json({ error: 'Enter a valid reviewed reading.' }, { status: 400 })
      updates.reviewed_reading = reviewed
      updates.reviewed_by = context.user.email || null
      updates.reviewed_at = new Date().toISOString()
    }
    const requestedStatus = String(body.status || '')
    if (['pending', 'retake', 'ready', 'used', 'cancelled'].includes(requestedStatus)) updates.status = requestedStatus
    if (body.invoiceId) updates.invoice_id = String(body.invoiceId)
  } else {
    if (body.status !== 'cancelled') return NextResponse.json({ error: 'The office must review this reading.' }, { status: 403 })
    updates.status = 'cancelled'
  }

  let query = context.admin.from('meter_reading_submissions').update(updates).eq('id', id)
  if (role === 'maintenance') query = query.eq('captured_by', context.user.id)
  const { data, error } = await query.select('*').maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, submission: data })
}
