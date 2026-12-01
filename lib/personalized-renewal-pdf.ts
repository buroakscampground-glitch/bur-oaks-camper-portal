import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { isRenewalRentTerms, type RenewalRentPayment, type RenewalRentTerms } from './renewal-rent-schedule.ts'

export type PersonalizedRenewalTerms = {
  camperName: string
  lotNumber: string
  currentAgreementEnd: string
  renewalStart: string
  renewalEnd: string
  annualRent: number
  paymentPlan: 'semiannual' | 'quarterly'
  payments?: RenewalRentPayment[]
}

export type PersonalizedRenewalCompletion = {
  decision: 'renew'
  signerName: string
  signedAt: string
}

const green = rgb(0.08, 0.28, 0.17)
const gold = rgb(0.69, 0.48, 0.16)
const ink = rgb(0.11, 0.12, 0.11)
const muted = rgb(0.35, 0.37, 0.35)
export const scheduledRenewalPdfSuffix = '-Personalized-Renewal-with-dates.pdf'
const scheduleSubjectPrefix = 'Bur Oaks renewal payment dates v1: '

export async function readPersonalizedRenewalPayments(bytes: Uint8Array | ArrayBuffer): Promise<RenewalRentTerms> {
  const pdf = await PDFDocument.load(bytes)
  const subject = pdf.getSubject() || ''
  if (!subject.startsWith(scheduleSubjectPrefix)) throw new Error('The signed renewal payment dates could not be verified.')
  const terms: unknown = JSON.parse(subject.slice(scheduleSubjectPrefix.length))
  if (!isRenewalRentTerms(terms)) throw new Error('The signed renewal payment dates could not be verified.')
  return terms
}

function money(value: number) {
  return value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

function dateLabel(value: string) {
  return new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago',
  })
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const words = text.split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (font.widthOfTextAtSize(candidate, size) <= width) line = candidate
    else {
      if (line) lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines
}

function paragraph(page: PDFPage, text: string, font: PDFFont, size: number, x: number, y: number, width: number, leading = size * 1.32) {
  const lines = wrap(text, font, size, width)
  lines.forEach((line, index) => page.drawText(line, { x, y: y - (index * leading), size, font, color: ink }))
  return y - (lines.length * leading)
}

function addYear(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  const maxDay = new Date(year + 1, month, 0, 12).getDate()
  return `${year + 1}-${String(month).padStart(2, '0')}-${String(Math.min(day, maxDay)).padStart(2, '0')}`
}

export function renewalTermDates(currentAgreementEnd: string) {
  const end = new Date(`${currentAgreementEnd}T12:00:00`)
  end.setDate(end.getDate() + 1)
  const renewalStart = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`
  return { renewalStart, renewalEnd: addYear(currentAgreementEnd) }
}

function signedDateLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('A valid signing date is required.')
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago',
  })
}

export async function stampPersonalizedRenewalPdf(
  source: Uint8Array | ArrayBuffer,
  completion: PersonalizedRenewalCompletion,
) {
  const signerName = completion.signerName.trim().replace(/\s+/g, ' ')
  if (completion.decision !== 'renew' || signerName.length < 3) throw new Error('A valid renewal signature is required.')

  const pdf = await PDFDocument.load(source)
  const page = pdf.getPage(0)
  if (!page || page.getWidth() < 600 || page.getHeight() < 780) {
    throw new Error('This is not a supported personalized renewal document.')
  }

  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const signature = await pdf.embedFont(StandardFonts.HelveticaOblique)
  const decisionY = 210.9

  page.drawText('X', { x: 54, y: decisionY + 0.5, size: 10.5, font: bold, color: green })
  page.drawText(signerName, { x: 51, y: decisionY - 64, size: 12, font: signature, color: green, maxWidth: 334 })
  page.drawText(signedDateLabel(completion.signedAt), { x: 423, y: decisionY - 64, size: 10.5, font: regular, color: green, maxWidth: 138 })
  page.drawText('Electronically completed in the Bur Oaks camper portal', { x: 48, y: 91, size: 7.5, font: bold, color: green })

  return pdf.save()
}

export async function createPersonalizedRenewalPdf(
  terms: PersonalizedRenewalTerms,
  completion?: PersonalizedRenewalCompletion,
) {
  if (!terms.camperName.trim() || !terms.lotNumber.trim()) throw new Error('Camper name and lot number are required.')
  if (!Number.isFinite(terms.annualRent) || terms.annualRent <= 0) throw new Error('A valid annual lot rent is required.')

  const pdf = await PDFDocument.create()
  const paymentTerms = terms.payments ? {
    contractEnd: terms.currentAgreementEnd,
    plan: terms.paymentPlan,
    annualRent: terms.annualRent,
    payments: terms.payments,
  } : null
  if (paymentTerms) {
    if (!isRenewalRentTerms(paymentTerms)) throw new Error('The renewal payment dates or amounts could not be verified.')
    pdf.setSubject(scheduleSubjectPrefix + JSON.stringify(paymentTerms))
  }
  const page = pdf.addPage([612, 792])
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const serif = await pdf.embedFont(StandardFonts.TimesRomanBold)
  const x = 48
  const width = 516

  page.drawRectangle({ x: 0, y: 704, width: 612, height: 88, color: green })
  page.drawText('BUR OAKS RESORT, INC.', { x, y: 752, size: 19, font: serif, color: rgb(1, 1, 1) })
  page.drawText('10303 Oaks Road  |  Alhambra, Illinois 62001  |  618-488-7927', { x, y: 730, size: 9.5, font: regular, color: rgb(0.94, 0.90, 0.78) })

  page.drawText('SEASONAL SITE RENEWAL', { x, y: 675, size: 20, font: serif, color: green })
  page.drawText('THE EXACT TERMS YOU ARE BEING ASKED TO RENEW', { x, y: 655, size: 8.5, font: bold, color: gold })

  const rows: Array<[string, string]> = [
    ['Camper', terms.camperName],
    ['Site', `Lot ${terms.lotNumber}`],
    ['Current agreement ends', dateLabel(terms.currentAgreementEnd)],
    ['Renewal term', `${dateLabel(terms.renewalStart)} through ${dateLabel(terms.renewalEnd)}`],
    ['Annual lot rent', money(terms.annualRent)],
    ['Payment schedule', paymentTerms ? `${paymentTerms.payments.length} installments. See page 2 for dates and amounts.` : terms.paymentPlan === 'quarterly'
      ? `Four payments of ${money(terms.annualRent / 4)}`
      : `Two payments of ${money(terms.annualRent / 2)}`],
  ]

  page.drawRectangle({ x, y: 490, width, height: 144, color: rgb(0.965, 0.966, 0.945), borderColor: rgb(0.77, 0.70, 0.52), borderWidth: 1 })
  rows.forEach(([label, value], index) => {
    const rowY = 611 - (index * 21)
    page.drawText(label.toUpperCase(), { x: x + 16, y: rowY, size: 7.5, font: bold, color: muted })
    page.drawText(value, { x: x + 180, y: rowY - 1, size: 11, font: index === 4 ? bold : regular, color: index === 4 ? green : ink })
  })

  let y = 458
  y = paragraph(page, 'Please review the personalized terms above before signing. Your signature renews this seasonal site for the stated 12-month term and annual lot-rent amount.', regular, 9.5, x, y, width) - 7
  y = paragraph(page, 'This renewal continues all current Lease terms, including any modifications, updates, or addenda provided with this Renewal Form. Those terms remain in effect unless this document states otherwise.', regular, 9.5, x, y, width) - 7
  y = paragraph(page, 'A completed renewal must be returned at least 90 days before the current agreement ends. If it is not returned by the required deadline, Bur Oaks may treat the site as not renewed and make it available to another camper.', regular, 9.5, x, y, width) - 7
  y = paragraph(page, 'There will be a 20% or $20 late charge, whichever is greater, on payments not received by the specified due date.', bold, 9.5, x, y, width) - 7
  y = paragraph(page, 'Camper understands that trees and natural vegetation are inherent campground conditions and assumes the associated risks, including falling trees, limbs, branches, or debris caused by wind, storms, decay, or other natural causes.', regular, 9.2, x, y, width) - 12

  page.drawRectangle({ x, y: y - 58, width, height: 58, color: rgb(0.93, 0.96, 0.93), borderColor: green, borderWidth: 1.2 })
  page.drawText('THIS IS NOT A BILL', { x: x + 16, y: y - 24, size: 10, font: bold, color: green })
  page.drawText('Choose Renew or Do Not Renew below, then type your legal name to sign securely.', { x: x + 16, y: y - 43, size: 9.2, font: regular, color: ink })

  const decisionY = y - 95
  page.drawText('[  ] YES, I am renewing this site for the terms and price shown above.', { x, y: decisionY, size: 10.5, font: bold, color: ink })
  page.drawText('[  ] NO, I am not renewing this site.', { x, y: decisionY - 28, size: 10.5, font: bold, color: ink })
  page.drawLine({ start: { x, y: decisionY - 70 }, end: { x: 390, y: decisionY - 70 }, thickness: 0.8, color: muted })
  page.drawLine({ start: { x: 420, y: decisionY - 70 }, end: { x: 564, y: decisionY - 70 }, thickness: 0.8, color: muted })
  page.drawText('Electronic signature', { x, y: decisionY - 84, size: 7.5, font: regular, color: muted })
  page.drawText('Date', { x: 420, y: decisionY - 84, size: 7.5, font: regular, color: muted })

  page.drawText('Dawn  |  Bur Oaks Resort, Inc.', { x, y: 30, size: 8.5, font: regular, color: muted })
  if (paymentTerms) {
    const schedulePage = pdf.addPage([612, 792])
    schedulePage.drawRectangle({ x: 0, y: 704, width: 612, height: 88, color: green })
    schedulePage.drawText('BUR OAKS RESORT, INC.', { x, y: 743, size: 19, font: serif, color: rgb(1, 1, 1) })
    schedulePage.drawText('Lot rent installment schedule', { x, y: 665, size: 22, font: serif, color: green })
    schedulePage.drawText(`Lot ${terms.lotNumber} | ${terms.camperName}`, { x, y: 638, size: 11, font: regular, color: muted, maxWidth: width })
    schedulePage.drawText('DUE DATE', { x, y: 586, size: 9, font: bold, color: muted })
    schedulePage.drawText('AMOUNT', { x: 425, y: 586, size: 9, font: bold, color: muted })
    paymentTerms.payments.forEach((payment, index) => {
      const rowY = 552 - index * 44
      schedulePage.drawLine({ start: { x, y: rowY + 19 }, end: { x: x + width, y: rowY + 19 }, thickness: 0.7, color: gold })
      schedulePage.drawText(dateLabel(payment.dueDate), { x, y: rowY, size: 13, font: regular, color: ink })
      schedulePage.drawText(money(payment.amount), { x: 425, y: rowY, size: 13, font: bold, color: green })
    })
    const totalY = 552 - paymentTerms.payments.length * 44
    schedulePage.drawText('Annual lot rent', { x, y: totalY, size: 13, font: bold, color: ink })
    schedulePage.drawText(money(paymentTerms.annualRent), { x: 425, y: totalY, size: 13, font: bold, color: green })
    schedulePage.drawText('Page 2 of 2', { x, y: 30, size: 8.5, font: regular, color: muted })
  }
  const bytes = await pdf.save()
  return completion ? stampPersonalizedRenewalPdf(bytes, completion) : bytes
}
