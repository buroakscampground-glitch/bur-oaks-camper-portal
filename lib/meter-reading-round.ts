export const activeMeterRoundKey = 'active_meter_reading_round'

export type MeterReadingRound = {
  id: string
  billingMonth: string
  startedAt: string
}

export function validMeterBillingMonth(value: unknown): value is string {
  return typeof value === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value)
}

export function parseMeterReadingRound(value: string): MeterReadingRound {
  const round = JSON.parse(value) as MeterReadingRound | null
  if (!round || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(round.id)
    || !validMeterBillingMonth(round.billingMonth) || !Number.isFinite(Date.parse(round.startedAt))) {
    throw new Error('The active meter reading round could not be verified.')
  }
  return round
}

export function meterRoundPhotoPrefix(round: MeterReadingRound) {
  return `reading-rounds/${round.id}/`
}

export function meterBillingMonthLabel(month: string) {
  if (!validMeterBillingMonth(month)) return ''
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${month}-01T12:00:00Z`))
}
