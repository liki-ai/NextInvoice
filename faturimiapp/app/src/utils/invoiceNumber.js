const MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function generateInvoiceNumber(existingInvoices, date = new Date()) {
  // An account whose invoices are mostly numbered 202610-008 keeps that scheme; the server applies the same rule.
  const issued = (existingInvoices || []).filter((inv) => inv.lifecycle !== 'draft');
  const dated = issued.filter((inv) => /^\d{6}-\d+$/.test(String(inv.number || ''))).length;
  if (dated > 0 && dated * 2 > issued.length) {
    const period = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
    const last = issued.reduce((max, inv) => {
      const match = String(inv.number || '').match(/^(\d{6})-(\d+)$/);
      return match && match[1] === period ? Math.max(max, Number(match[2]) || 0) : max;
    }, 0);
    return `${period}-${String(last + 1).padStart(3, '0')}`;
  }
  const prefix = MONTH_ABBR[date.getMonth()];
  // The one after the highest of the month, as the server does, so a gap never leads to a number already used.
  const last = issued.reduce((max, inv) => {
    const match = String(inv.number || '').match(/^([A-Z]{3})-(\d+)$/);
    return match && match[1] === prefix ? Math.max(max, Number(match[2]) || 0) : max;
  }, 0);
  return `${prefix}-${String(last + 1).padStart(3, '0')}`;
}

/**
 * Every invoice number this phone knows of. An invoicer's phone holds only their own invoices, so the
 * company's other numbers (`numbers`) come separately; the phone's own invoices are the newer word.
 */
export function mergeNumbers(numbers, invoices) {
  const own = new Set((invoices || []).map((inv) => inv.id));
  return [...(invoices || []), ...(numbers || []).filter((item) => !own.has(item.id))];
}

/**
 * The number an invoice is issued with: its own, or the next free one when another issued invoice has it
 * or it is only a draft's. The server does the same; doing it here keeps the PDF that is shared at once
 * from carrying a number that is already taken.
 */
export function freeInvoiceNumber(proposed, existing, ownId, date) {
  const others = (existing || []).filter((item) => !ownId || item.id !== ownId);
  const number = String(proposed || '');
  const taken = others.some((item) => item.lifecycle !== 'draft' && String(item.number || '') === number);
  if (number && !number.startsWith('DRAFT-') && !taken) return number;
  return generateInvoiceNumber(others, date);
}

export function formatDateForInvoice(date, locale) {
  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDate();
  const month = MONTH_ABBR[d.getMonth()];
  const year = d.getFullYear();
  return `${month} ${day}, ${year}`;
}

export function isoDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString().slice(0, 10);
}
