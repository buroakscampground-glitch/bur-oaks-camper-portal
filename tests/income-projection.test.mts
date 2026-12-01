import assert from 'node:assert/strict'
import test from 'node:test'
import { buildIncomeProjection } from '../lib/income-projection.ts'

test('projection keeps rent, association, and seasonal electric separate', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '1', camperIds: ['a'], annualLotRent: 1_200 },
      { lotNumber: '2', camperIds: ['b'], annualLotRent: 1_800 },
    ],
    readings: [
      { camper_id: 'a', reading_date: '2025-01-15', amount_due: 100 },
      { camper_id: 'a', reading_date: '2025-07-15', amount_due: 200 },
      { camper_id: 'b', reading_date: '2025-01-15', amount_due: 50 },
      { camper_id: 'b', reading_date: '2025-07-15', amount_due: 150 },
    ],
    invoices: [
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-04-01' },
      { camper_id: 'b', invoice_type: 'Association Fee', due_date: '2026-03-01' },
    ],
    associationFee: 250,
    fallbackAssociationMonth: 1,
    lotRentTiming: 'history',
  })

  assert.equal(result.months[3].lotRent, 1_350)
  assert.equal(result.months[4].lotRent, 150)
  assert.equal(result.months[1].association, 500)
  assert.equal(result.months[2].association, 0)
  assert.equal(result.months[0].electric, 150)
  assert.equal(result.months[6].electric, 350)
  assert.equal(result.annualLotRent, 3_000)
  assert.equal(result.annualAssociation, 500)
})

test('seasonal campground electric average fills a site with missing history', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '1', camperIds: ['a'], annualLotRent: 0 },
      { lotNumber: '2', camperIds: ['b'], annualLotRent: 0 },
    ],
    readings: [{ camper_id: 'a', reading_date: '2025-08-15', amount_due: 125 }],
    invoices: [],
    associationFee: 250,
    fallbackAssociationMonth: 3,
  })

  assert.equal(result.months[7].electric, 250)
  assert.equal(result.exactElectricSiteMonths, 1)
  assert.equal(result.totalElectricSiteMonths, 24)
})

test('latest lot-rent invoice fills a missing saved annual rent amount', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '9', camperIds: ['camper-9'], annualLotRent: 0 }],
    readings: [],
    invoices: [{ camper_id: 'camper-9', invoice_type: 'Lot Rent', due_date: '2026-05-01', total_due: 2_400 }],
    associationFee: 250,
    fallbackAssociationMonth: 2,
    lotRentTiming: 'history',
  })

  assert.equal(result.months[4].lotRent, 2_400)
  assert.equal(result.inferredRentSites, 1)
  assert.equal(result.missingRentSites, 0)
})

test('actual monthly income only counts successfully paid invoices on the paid date', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '12', camperIds: ['camper-12'], annualLotRent: 2_000 }],
    readings: [
      { camper_id: 'camper-12', reading_date: '2026-08-20', amount_due: 85 },
      { camper_id: 'camper-12', reading_date: '2025-08-20', amount_due: 75 },
    ],
    invoices: [
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2026-04-01', paid_at: '2026-04-05T12:00:00Z', total_due: 2_000, status: 'paid' },
      { camper_id: 'camper-12', invoice_type: 'Association Fee', due_date: '2026-03-01', total_due: 250, status: 'open' },
      { camper_id: 'camper-12', invoice_type: 'Association Fee', due_date: '2026-03-01', total_due: 250, status: 'cancelled' },
      { camper_id: 'camper-12', invoice_type: 'Electric + Water/Trash', due_date: '2026-08-20', paid_at: '2026-09-02T12:00:00Z', total_due: 85, status: 'paid' },
      { camper_id: 'camper-12', invoice_type: 'Electric + Water/Trash', due_date: '2026-09-01', total_due: 95, status: 'processing' },
    ],
    associationFee: 250,
    fallbackAssociationMonth: 2,
    projectionYear: 2026,
    lotRentTiming: 'history',
  })

  assert.equal(result.months[8].actualElectric, 85)
  assert.equal(result.months[3].actualLotRent, 2_000)
  assert.equal(result.months[2].actualAssociation, 0)
  assert.equal(result.actualTotal, 2_085)
  assert.equal(result.processingIncome, 95)
})

test('spread planning mode spreads annual lot rent instead of creating an artificial April spike', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '20', camperIds: ['camper-20'], annualLotRent: 2_400 }],
    readings: [],
    invoices: [{ camper_id: 'camper-20', invoice_type: 'Lot Rent', due_date: '2026-04-01', total_due: 2_400 }],
    associationFee: 0,
    fallbackAssociationMonth: 2,
    lotRentTiming: 'spread',
  })

  assert.deepEqual(result.months.map((month) => month.lotRent), Array(12).fill(200))
})

test('a quarterly schedule repeats the actual prior due dates instead of the renewal anniversary', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: 'FF1', camperIds: ['camper-ff1'], annualLotRent: 1_500, rentPaymentPlan: 'quarterly' }],
    readings: [],
    invoices: [
      { camper_id: 'camper-ff1', invoice_type: 'Lot Rent', due_date: '2026-11-08', total_due: 375, status: 'paid' },
      { camper_id: 'camper-ff1', invoice_type: 'Association Fee', due_date: '2027-02-01', total_due: 250 },
    ],
    renewals: [
      { camper_id: 'camper-ff1', lot_number: 'FF1', contract_end_date: '2027-04-01' },
    ],
    associationFee: 250,
    fallbackAssociationMonth: 1,
    projectionYear: 2027,
    lotRentTiming: 'contract',
  })

  assert.equal(result.months[1].lotRent, 375)
  assert.equal(result.months[4].lotRent, 375)
  assert.equal(result.months[7].lotRent, 375)
  assert.equal(result.months[10].lotRent, 375)
  assert.equal(result.months[1].association, 250)
  assert.equal(result.months[4].association, 0)
  assert.equal(result.contractDateMatches, 1)
  assert.equal(result.rentForecastDetails[0].installments[3].dueDate, '2027-11-08')
})

test('saved payment schedules forecast November and December, and honor posted rent only once', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '4', camperIds: ['a'], annualLotRent: 1_500, rentPaymentPlan: 'semiannual' },
      { lotNumber: '5', camperIds: ['b'], annualLotRent: 1_600, rentPaymentPlan: 'quarterly' },
      { lotNumber: '6', camperIds: ['c'], annualLotRent: 1_500, rentPaymentPlan: 'semiannual' },
    ],
    readings: [],
    invoices: [
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-12-14', subtotal: 750, total_due: 750, status: 'paid' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2027-06-14', subtotal: 750, total_due: 755, late_fee: 5, status: 'open' },
      { camper_id: 'b', invoice_type: 'Quarterly Lot Rent', due_date: '2026-11-01', subtotal: 400, total_due: 400, status: 'paid' },
      { camper_id: 'b', invoice_type: 'Quarterly Lot Rent', due_date: '2027-05-01', subtotal: 400, total_due: 400, status: 'open' },
      { camper_id: 'c', invoice_type: 'Quarterly Lot Rent', due_date: '2027-02-01', subtotal: 375, total_due: 375, status: 'open' },
    ],
    renewals: [{ camper_id: 'a', lot_number: '4', contract_end_date: '2027-04-01' }],
    associationFee: 0,
    fallbackAssociationMonth: 1,
    projectionYear: 2027,
    lotRentTiming: 'contract',
  })

  assert.deepEqual(result.months.map((month) => month.estimatedLotRent), [0, 400, 0, 0, 0, 0, 0, 400, 0, 0, 400, 750])
  assert.equal(result.annualEstimatedRent, 1_950)
  assert.equal(result.annualPostedRent, 1_530)
  assert.equal(result.months[5].grossLotRent, 755)
  assert.deepEqual(result.rentSchedulesToReview, ['6'])
})

test('carry-forward uses recurring billed amounts and limits new-camper estimates to the known start', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '3', camperIds: ['a'], annualLotRent: 1600, rentPaymentPlan: 'quarterly' },
      { lotNumber: '4', camperIds: ['b'], annualLotRent: 1500, rentPaymentPlan: 'semiannual' },
      { lotNumber: '5', camperIds: ['c'], annualLotRent: 1750, rentPaymentPlan: 'semiannual', camperSinceDate: '2027-10-17' },
      { lotNumber: '6', camperIds: ['d'], annualLotRent: 1600, rentPaymentPlan: 'quarterly' },
    ],
    renewals: [
      { camper_id: 'b', lot_number: '4', contract_end_date: '2027-11-01' },
      { camper_id: 'c', lot_number: '5', contract_start_date: '2027-10-17', contract_end_date: '2028-10-17' },
      { camper_id: 'd', lot_number: '6', contract_end_date: '2027-03-01', rent_payment_plan: 'quarterly' },
    ],
    readings: [],
    invoices: [
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-12-01', total_due: 375, status: 'paid' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2027-03-01', total_due: 375, status: 'sent' },
      { camper_id: 'd', invoice_type: 'Lot Rent', due_date: '2026-12-01', total_due: 375, status: 'sent' },
    ],
    associationFee: 0,
    fallbackAssociationMonth: 1,
    projectionYear: 2027,
    lotRentTiming: 'contract',
  })

  assert.deepEqual(result.rentForecastDetails[0].installments, ['06', '09', '12'].map((month) => ({
    dueDate: `2027-${month}-01`, amount: 375, source: 'previously billed rate',
  })))
  assert.deepEqual(result.rentForecastDetails[1].installments, [])
  assert.deepEqual(result.rentForecastDetails[2].installments, [{ dueDate: '2027-11-01', amount: 875, source: 'saved rate' }])
  assert.deepEqual(result.rentForecastDetails[3].installments, [{ dueDate: '2027-12-01', amount: 375, source: 'previously billed rate' }])
  assert.deepEqual(result.rentSchedulesToReview, ['3', '4', '6'])
})

test('continuing forecast honors saved installments, recorded departures, and a replacement’s own start', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '1', camperIds: ['stay'], annualLotRent: 1600, rentPaymentPlan: 'quarterly' },
      { lotNumber: '2', camperIds: ['leaving'], annualLotRent: 1500, rentPaymentPlan: 'semiannual' },
      { lotNumber: '3', camperIds: ['cancelled'], annualLotRent: 1500, rentPaymentPlan: 'quarterly' },
      { lotNumber: '4', camperIds: ['replacement'], annualLotRent: 1750, rentPaymentPlan: 'semiannual', camperSinceDate: '2027-07-17' },
      { lotNumber: '5', camperIds: ['exempt'], annualLotRent: 1500, lotRentExempt: true },
    ],
    renewals: [
      { camper_id: 'leaving', lot_number: '2', contract_end_date: '2027-06-30', status: 'Camper Leaving' },
      { camper_id: 'cancelled', lot_number: '3', status: 'Lease Cancelled' },
      { camper_id: 'former', lot_number: '4', contract_end_date: '2027-06-30', status: 'Campground Not Renewing' },
    ],
    invoices: [
      { camper_id: 'stay', invoice_type: 'Lot Rent', due_date: '2026-11-01', total_due: 400, status: 'paid' },
      { camper_id: 'stay', invoice_type: 'Lot Rent', due_date: '2027-02-01', total_due: 400, status: 'sent' },
      { camper_id: 'leaving', invoice_type: 'Lot Rent', due_date: '2026-12-01', total_due: 750, status: 'paid' },
      { camper_id: 'former', invoice_type: 'Lot Rent', due_date: '2027-10-01', total_due: 400, status: 'sent' },
      { camper_id: 'replacement', invoice_type: 'Lot Rent', due_date: '2027-08-01', total_due: 875, status: 'sent' },
    ],
    readings: [], associationFee: 0, fallbackAssociationMonth: 0, projectionYear: 2027, lotRentTiming: 'continuing',
  })

  assert.equal(result.annualContinuingRent, 3225)
  assert.equal(result.annualPostedRent, 1275)
  assert.equal(result.months[1].continuingLotRent, 400)
  assert.equal(result.months[5].continuingLotRent, 750)
  assert.equal(result.months[7].continuingLotRent, 1275)
  assert.equal(result.months[10].continuingLotRent, 400)
  assert.equal(result.months[11].continuingLotRent, 0)
})

test('a prior-year rent month survives a rate change and keeps the recorded due day', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '1', camperIds: ['stay'], annualLotRent: 1600, rentPaymentPlan: 'quarterly', camperSinceDate: '2026-10-16' },
      { lotNumber: '2', camperIds: ['leave'], annualLotRent: 1500, rentPaymentPlan: 'semiannual' },
    ],
    renewals: [
      { camper_id: 'stay', lot_number: '1', contract_end_date: '2027-11-01' },
      { camper_id: 'leave', lot_number: '2', contract_end_date: '2027-04-10', status: 'Camper Leaving' },
    ],
    invoices: [
      { camper_id: 'stay', invoice_type: 'Lot Rent', due_date: '2026-10-14', total_due: 375, status: 'paid' },
      { camper_id: 'leave', invoice_type: 'Lot Rent', due_date: '2026-10-14', total_due: 750, status: 'paid' },
    ],
    readings: [], associationFee: 0, fallbackAssociationMonth: 0, projectionYear: 2027, lotRentTiming: 'continuing',
  })

  assert.equal(result.annualContinuingRent, 1600)
  assert.deepEqual(result.months.filter((month) => month.continuingLotRent > 0).map((month) => month.label), ['January', 'April', 'July', 'October'])
  assert.equal(result.annualAssumedTimingRent, 1600)
})

test('default lot-rent projection uses real invoice due dates and ignores voided bills', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '11', camperIds: ['camper-11'], annualLotRent: 1_600 },
      { lotNumber: '12', camperIds: ['camper-12'], annualLotRent: 1_500 },
    ],
    readings: [],
    invoices: [
      { camper_id: 'camper-11', invoice_type: 'Quarterly Lot Rent', due_date: '2026-11-01', total_due: 400, status: 'sent' },
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2026-12-01', total_due: 375, status: 'paid' },
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2026-11-01', total_due: 375, status: 'void' },
      { camper_id: 'camper-12', invoice_type: 'Association Fee', due_date: '2026-11-01', total_due: 250, status: 'sent' },
    ],
    associationFee: 0,
    fallbackAssociationMonth: 1,
    projectionYear: 2026,
  })

  assert.equal(result.months[10].grossLotRent, 400)
  assert.equal(result.months[11].grossLotRent, 375)
  assert.equal(result.months[0].grossLotRent, 0)
  assert.equal(result.annualLotRent, 775)
  assert.equal(result.scheduledRentInvoices, 2)
  assert.equal(result.scheduledRentSites, 2)
})

test('a signed rolling term stays complete when a prior-term payment falls in the same calendar year', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '12', camperIds: ['a'], annualLotRent: 1500, rentPaymentPlan: 'semiannual' }],
    renewals: [{
      camper_id: 'a', lot_number: '12', contract_end_date: '2027-03-25', status: 'Renewing',
      annual_rent: 1500, rent_payment_plan: 'semiannual',
      signed_document: { signed_at: '2026-11-25T15:00:00Z', signature_status: 'signed' },
    }],
    readings: [],
    invoices: [
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-10-01', total_due: 375, status: 'paid' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2027-01-01', total_due: 375, status: 'sent' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2027-04-01', total_due: 750, status: 'sent' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2027-10-01', total_due: 750, status: 'sent' },
    ],
    associationFee: 0,
    fallbackAssociationMonth: 1,
    projectionYear: 2027,
    lotRentTiming: 'contract',
  })

  assert.equal(result.annualPostedRent, 1875)
  assert.equal(result.annualEstimatedRent, 0)
  assert.deepEqual(result.rentSchedulesToReview, [])
})

test('newest electric season receives more weight as current readings are entered', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '18', camperIds: ['camper-18'], annualLotRent: 0 }],
    readings: [
      { camper_id: 'camper-18', reading_date: '2025-07-15', amount_due: 60 },
      { camper_id: 'camper-18', reading_date: '2026-07-15', amount_due: 120 },
    ],
    invoices: [],
    associationFee: 0,
    fallbackAssociationMonth: 2,
  })

  assert.equal(result.latestElectricYear, 2026)
  assert.equal(result.months[6].electric, 100)
})

test('posted income follows exact 2027 due months regardless of forecast assumptions', () => {
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '12', camperIds: ['camper-12'], annualLotRent: 1500 }],
    readings: [{ camper_id: 'camper-12', reading_date: '2026-08-20', amount_due: 85 }],
    invoices: [
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2027-01-01', paid_at: '2026-12-12', total_due: 750, status: 'paid' },
      { camper_id: 'camper-12', invoice_type: 'Association Fee', due_date: '2027-02-01', total_due: 250, status: 'open' },
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2027-03-01', total_due: 750, status: 'cancelled' },
      { camper_id: 'camper-12', invoice_type: 'Electric', due_date: '2027-02-01', total_due: 85, status: 'sent' },
      { camper_id: 'camper-12', invoice_type: 'Lot Rent', due_date: '2026-12-31', total_due: 750, status: 'sent' },
    ],
    associationFee: 100,
    fallbackAssociationMonth: 3,
    projectionYear: 2027,
    lotRentTiming: 'spread',
  })

  assert.equal(result.months[0].postedLotRent, 750)
  assert.equal(result.months[1].postedAssociation, 250)
  assert.equal(result.months[2].postedLotRent, 0)
  assert.equal(result.months[3].postedAssociation, 0)
  assert.equal(result.annualPostedRent, 750)
  assert.equal(result.annualPostedAssociation, 250)
  assert.equal(result.months[0].postedOpenBalance, 0)
  assert.equal(result.annualPostedOpenBalance, 250)
  assert.equal(result.actualTotal, 0)
})

test('reconciles occupied sites with saved annual rates and shows the span of prior portal invoices', () => {
  const result = buildIncomeProjection({
    sites: [
      { lotNumber: '1', camperIds: ['a'], annualLotRent: 1500 },
      { lotNumber: '2', camperIds: ['b'], annualLotRent: 0 },
      { lotNumber: '3', camperIds: ['c'], annualLotRent: 1500, lotRentExempt: true },
    ],
    readings: [],
    invoices: [
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-09-01', total_due: 375, status: 'paid' },
      { camper_id: 'a', invoice_type: 'Lot Rent', due_date: '2026-12-01', total_due: 375, status: 'sent' },
      { camper_id: 'b', invoice_type: 'Lot Rent', due_date: '2027-02-01', total_due: 400, status: 'sent' },
      { camper_id: 'a', invoice_type: 'Association Fee', due_date: '2027-04-01', total_due: 250, status: 'sent' },
    ],
    associationFee: 250,
    fallbackAssociationMonth: 1,
    projectionYear: 2027,
  })

  assert.equal(result.savedAnnualRent, 1500)
  assert.equal(result.sitesWithSavedRent, 1)
  assert.deepEqual(result.sitesMissingSavedRent, ['2'])
  assert.equal(result.rentExemptSites, 1)
  assert.equal(result.annualPostedRent, 400)
  assert.equal(result.annualAssociation, 250)
  assert.equal(result.months[1].association, 0)
  assert.equal(result.months[3].association, 250)
  assert.deepEqual(result.previousYearRent, { amount: 750, firstDue: '2026-09-01', lastDue: '2026-12-01' })
})

test('mature payment outcomes gently teach the expected collection forecast', () => {
  const invoices = [
    ...Array.from({ length: 5 }, (_, index) => ({
      camper_id: 'camper-30',
      invoice_type: 'Lot Rent',
      due_date: `2025-0${index + 1}-01`,
      paid_at: `2025-0${index + 1}-03T12:00:00Z`,
      total_due: 100,
      status: 'paid',
    })),
    { camper_id: 'camper-30', invoice_type: 'Lot Rent', due_date: '2025-06-01', total_due: 100, status: 'open' },
  ]
  const result = buildIncomeProjection({
    sites: [{ lotNumber: '30', camperIds: ['camper-30'], annualLotRent: 1_200 }],
    readings: [{ camper_id: 'camper-30', reading_date: '2026-07-15', kwh_used: 450, amount_due: 90 }],
    invoices,
    associationFee: 0,
    fallbackAssociationMonth: 2,
    lotRentTiming: 'spread',
    asOfDate: '2026-09-10T12:00:00Z',
  })

  assert.ok(result.collectionRates.lotRent < 1)
  assert.ok(result.collectionRates.lotRent >= .75)
  assert.ok(result.annualTotal < result.annualGrossPotential)
  assert.equal(result.paymentsLearned, 5)
  assert.equal(result.electricReadingsLearned, 1)
  assert.equal(result.electricKwhLearned, 450)
})
