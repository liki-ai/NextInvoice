import { normalizeTaxRate } from '../pdf/invoiceTemplates';
import { toNumber } from './money';

// Unit prices are always stored net of VAT. An invoice with `pricesIncludeTax` had them typed with VAT
// included: they are worked back to net when saved, and shown with VAT again when it is reopened.

// Kept to 8 decimals so that quantity × price × VAT comes back to exactly the amount that was typed.
export function netFromGross(gross, taxRate) {
  return Math.round((toNumber(gross) / (1 + normalizeTaxRate(taxRate) / 100)) * 1e8) / 1e8;
}

export function grossFromNet(net, taxRate) {
  return Math.round(toNumber(net) * (1 + normalizeTaxRate(taxRate) / 100) * 1e6) / 1e6;
}

// The lines as they are stored and invoiced, whichever way their prices were typed.
export function netItems(items, pricesIncludeTax, taxRate) {
  if (!pricesIncludeTax || normalizeTaxRate(taxRate) === 0) return items || [];
  return (items || []).map((it) =>
    String(it.unitPrice ?? '').trim() === '' ? it : { ...it, unitPrice: netFromGross(it.unitPrice, taxRate) },
  );
}
