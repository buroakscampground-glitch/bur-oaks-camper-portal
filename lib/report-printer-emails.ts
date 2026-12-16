export function uniquePrinterEmails(values: Array<string | undefined>) {
  return [...new Set(values
    .flatMap((value) => String(value || '').split(/[,;\n]/))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => /^\S+@\S+\.\S+$/.test(value)))]
}

export function paymentReportPrinterEmails(env = process.env) {
  const configured = uniquePrinterEmails([env.PAYMENT_REPORT_PRINTER_EMAILS])
  if (configured.length) return configured

  return uniquePrinterEmails([
    env.PUMP_OUT_PRINTER_EMAIL,
    env.PUMP_OUT_SECOND_PRINTER_EMAIL,
    env.PUMP_OUT_ADDITIONAL_PRINTER_EMAILS,
    'una63106xie2gt@print.epsonconnect.com',
    'hcv125660p5464@print.epsonconnect.com',
  ])
}
