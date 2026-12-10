import { CANCELLED_NEW_YEARS_EVE_2026_ID } from '../../../lib/cancelled-events'
import { NextResponse } from 'next/server'
import { eventFlyers2026 } from '../../../lib/event-flyers'
import { getAuthenticatedContext } from '../../../lib/server-auth'
import { checkRateLimit } from '../../../lib/rate-limit'
import { sendStaffWebPush } from '../../../lib/staff-web-push'

export const runtime = 'nodejs'

const allowedResponses = ['Going', 'Maybe', 'Not Going']
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function findOrCreateEvent(context: NonNullable<Awaited<ReturnType<typeof getAuthenticatedContext>>>, slug: string) {
  const flyer = eventFlyers2026.find((event) => event.slug === slug)

  if (!flyer) {
    return { flyer: null, event: null }
  }

  const { data: existingEvents, error: existingEventError } = await context.admin
    .from('events')
    .select('*')
    .eq('title', flyer.title)
    .eq('event_date', flyer.date)
    .limit(1)

  if (existingEventError) throw existingEventError

  const existingEvent = existingEvents?.[0]

  if (existingEvent) {
    return { flyer, event: existingEvent }
  }

  const { data: createdEvent, error } = await context.admin
    .from('events')
    .insert({
      title: flyer.title,
      event_date: flyer.date,
      description: flyer.description,
    })
    .select('*')
    .single()

  if (error) {
    throw error
  }

  return { flyer, event: createdEvent }
}

async function resolveEvent(
  context: NonNullable<Awaited<ReturnType<typeof getAuthenticatedContext>>>,
  slug: string,
  eventId: string,
) {
  if (eventId) {
    if (!uuidPattern.test(eventId)) return { flyer: null, event: null }

    const { data: event, error } = await context.admin
      .from('events')
      .select('*')
      .eq('id', eventId)
      .neq('id', CANCELLED_NEW_YEARS_EVE_2026_ID)
      .maybeSingle()

    if (error) throw error
    return { flyer: null, event }
  }

  return findOrCreateEvent(context, slug)
}

async function getEventStatus(
  context: NonNullable<Awaited<ReturnType<typeof getAuthenticatedContext>>>,
  slug: string,
  eventId: string,
) {
  const { event } = await resolveEvent(context, slug, eventId)

  if (!event) {
    return null
  }

  const { data: rsvps, error: rsvpError } = await context.admin
    .from('event_rsvps')
    .select('*')
    .eq('event_id', event.id)

  if (rsvpError) throw rsvpError

  const safeRsvps = Array.from(new Map((rsvps || []).map((item) => [String(item.camper_id), item])).values())
  const myRsvp = safeRsvps.find((rsvp) => rsvp.camper_id === context.camper.id)
  const goingCamperIds = Array.from(
    new Set(
      safeRsvps
        .filter((rsvp) => rsvp.response === 'Going' && rsvp.camper_id)
        .map((rsvp) => rsvp.camper_id)
    )
  )
  let goingCampers: Array<{ name: string; lotNumber: string | null }> = []

  if (goingCamperIds.length) {
    const { data: optedInCampers, error: camperError } = await context.admin
      .from('campers')
      .select('id,first_name,last_name,lot_number,directory_opt_in')
      .in('id', goingCamperIds)
      .eq('directory_opt_in', true)

    if (camperError) throw camperError

    goingCampers = (optedInCampers || []).map((camper) => ({
      name: `${camper.first_name || ''} ${camper.last_name || ''}`.trim() || 'Camper',
      lotNumber: camper.lot_number || null,
    }))
  }

  return {
    eventId: event.id,
    myResponse: myRsvp?.response || null,
    goingCampers,
    counts: {
      going: safeRsvps.filter((rsvp) => rsvp.response === 'Going').length,
      maybe: safeRsvps.filter((rsvp) => rsvp.response === 'Maybe').length,
      notGoing: safeRsvps.filter((rsvp) => rsvp.response === 'Not Going').length,
    },
  }
}

export async function GET(request: Request) {
  const context = await getAuthenticatedContext(request)

  if (!context) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  const slug = new URL(request.url).searchParams.get('slug') || ''
  const eventId = new URL(request.url).searchParams.get('eventId') || ''
  if (slug === 'buroaksgiving') {
    return NextResponse.json({ error: 'Use the special Thanksgiving signup.', redirect: '/thanksgiving' }, { status: 409 })
  }

  try {
    const status = await getEventStatus(context, slug, eventId)

    if (!status) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }

    return NextResponse.json({ success: true, ...status })
  } catch (error) {
    console.error('Event RSVP status failed:', error)
    return NextResponse.json({ error: 'Unable to load event response' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(request, 'event-rsvp', 20, 10 * 60_000)
  if (!rateLimit.allowed) return NextResponse.json({ error: 'Too many RSVP changes. Please wait and try again.' }, { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfter) } })

  const context = await getAuthenticatedContext(request)

  if (!context) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  const body = await request.json().catch(() => ({}))
  const slug = String(body.slug || '')
  const eventId = String(body.eventId || '')
  const response = String(body.response || '')

  if (slug === 'buroaksgiving') {
    return NextResponse.json({ error: 'Use the special Thanksgiving signup.', redirect: '/thanksgiving' }, { status: 409 })
  }

  if (!allowedResponses.includes(response)) {
    return NextResponse.json({ error: 'Invalid response' }, { status: 400 })
  }

  try {
    const { flyer, event } = await resolveEvent(context, slug, eventId)

    if (!event) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }

    const { data: existingRsvps, error: existingRsvpError } = await context.admin
      .from('event_rsvps')
      .select('id')
      .eq('event_id', event.id)
      .eq('camper_id', context.camper.id)

    if (existingRsvpError) throw existingRsvpError

    const { error } = existingRsvps?.length
      ? await context.admin.from('event_rsvps').update({ response }).eq('event_id', event.id).eq('camper_id', context.camper.id)
      : await context.admin
          .from('event_rsvps')
          .insert({ event_id: event.id, camper_id: context.camper.id, response })

    if (error) {
      throw error
    }

    const camperName = `${context.camper.first_name || ''} ${context.camper.last_name || ''}`.trim() || 'A camper'
    await sendStaffWebPush(context.admin, {
      title: 'New event RSVP',
      body: `${camperName} at Site ${context.camper.lot_number || 'Unknown'} answered ${response} for ${flyer?.title || event.title}.`,
      urlByRole: { admin: '/admin/rsvps', event_coordinator: '/community/rsvps' },
      tag: 'event-rsvp',
      roles: ['event_coordinator'],
    }).catch((pushError) => console.error('RSVP app alert failed:', pushError))

    const status = await getEventStatus(context, slug, eventId)

    return NextResponse.json({ success: true, ...status })
  } catch (error) {
    console.error('Event RSVP save failed:', error)
    return NextResponse.json({ error: 'Unable to save event response' }, { status: 500 })
  }
}
