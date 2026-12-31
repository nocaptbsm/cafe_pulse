import type { DatasetType, StandardImportField } from './constants.js';

const HEADER_ALIASES: Record<StandardImportField, string[]> = {
  customer_id: ['customer_id', 'cust_id', 'guest_id', 'client_id', 'member_id'],
  customer_name: [
    'customer_name',
    'name',
    'guest_name',
    'full_name',
    'client_name',
    'customer',
    'guest',
  ],
  phone_number: [
    'phone_number',
    'phone',
    'mobile_number',
    'mobile',
    'contact_no',
    'contact_number',
    'contact',
    'whatsapp',
    'whatsapp_number',
    'tel',
    'telephone',
  ],
  email: ['email', 'email_id', 'email_address', 'e_mail', 'mail'],
  birthday: ['birthday', 'dob', 'date_of_birth', 'birth_date', 'bday'],
  order_id: [
    'order_id',
    'bill_no',
    'bill_number',
    'bill_id',
    'invoice_no',
    'invoice_id',
    'receipt_no',
    'receipt_id',
    'txn_id',
    'transaction_id',
  ],
  order_date: [
    'order_date',
    'bill_date',
    'date',
    'txn_date',
    'transaction_date',
    'invoice_date',
    'ordered_at',
    'purchase_date',
  ],
  order_amount: [
    'order_amount',
    'net_amount',
    'amount',
    'total',
    'bill_amount',
    'grand_total',
    'total_amount',
    'invoice_amount',
    'payable',
    'spend',
  ],
  items: ['items', 'item', 'item_name', 'items_ordered', 'product', 'products', 'menu_item', 'dish'],
  quantity: ['quantity', 'qty', 'item_qty', 'total_qty', 'units'],
  coupon_code: ['coupon_code', 'coupon', 'promo_code', 'voucher_code', 'discount_code'],
};

function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function suggestColumnMappings(headers: string[]): {
  mapping: Partial<Record<StandardImportField, string>>;
  detectedDatasetType: DatasetType;
} {
  const mapping: Partial<Record<StandardImportField, string>> = {};
  const usedHeaders = new Set<string>();

  for (const field of Object.keys(HEADER_ALIASES) as StandardImportField[]) {
    const aliases = HEADER_ALIASES[field];
    const matched = headers.find((header) => {
      if (usedHeaders.has(header)) return false;
      const norm = normalizeHeaderKey(header);
      return aliases.includes(norm);
    });
    if (matched) {
      mapping[field] = matched;
      usedHeaders.add(matched);
    }
  }

  // Fallback substring matching for remaining unmapped headers
  for (const field of Object.keys(HEADER_ALIASES) as StandardImportField[]) {
    if (mapping[field]) continue;
    const aliases = HEADER_ALIASES[field];
    const matched = headers.find((header) => {
      if (usedHeaders.has(header)) return false;
      const norm = normalizeHeaderKey(header);
      return aliases.some((alias) => alias.length >= 4 && norm.includes(alias));
    });
    if (matched) {
      mapping[field] = matched;
      usedHeaders.add(matched);
    }
  }

  const hasTransactionSignals = Boolean(mapping.order_date && mapping.order_amount);
  return {
    mapping,
    detectedDatasetType: hasTransactionSignals ? 'detailed_transactions' : 'basic_customers',
  };
}

export function parseCurrencyAmount(rawInput: unknown): {
  valid: boolean;
  amount: number | null;
  reason?: string;
} {
  if (rawInput === null || rawInput === undefined || rawInput === '') {
    return { valid: false, amount: null, reason: 'Missing order amount' };
  }

  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || rawInput < 0) {
      return { valid: false, amount: null, reason: 'Order amount must be a non-negative number' };
    }
    return { valid: true, amount: Math.round(rawInput * 100) / 100 };
  }

  const raw = String(rawInput).trim();
  if (!raw) {
    return { valid: false, amount: null, reason: 'Empty order amount' };
  }

  if (/^\(.*\)$/.test(raw) || raw.startsWith('-')) {
    return { valid: false, amount: null, reason: 'Negative order amounts are not allowed' };
  }

  // Strip common currency prefixes/symbols and thousands commas
  const cleaned = raw
    .replace(/(?:INR|USD|EUR|GBP|Rs\.?|₹|\$|€|£)/gi, '')
    .replace(/,/g, '')
    .trim();

  if (!/^\d+(?:\.\d{1,4})?$/.test(cleaned)) {
    return { valid: false, amount: null, reason: `Invalid amount format: "${raw}"` };
  }

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { valid: false, amount: null, reason: 'Invalid numeric amount' };
  }

  return { valid: true, amount: Math.round(parsed * 100) / 100 };
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function buildUtcDateIfValid(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
): Date | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function parseFlexibleDate(
  rawInput: unknown,
  preferredFormat: 'auto' | 'DMY' | 'MDY' | 'YMD' = 'auto',
): {
  valid: boolean;
  date: Date | null;
  iso: string | null;
  dateOnly: string | null;
  reason?: string;
} {
  if (rawInput === null || rawInput === undefined || rawInput === '') {
    return { valid: false, date: null, iso: null, dateOnly: null, reason: 'Missing date' };
  }

  if (rawInput instanceof Date) {
    if (Number.isNaN(rawInput.getTime())) {
      return { valid: false, date: null, iso: null, dateOnly: null, reason: 'Invalid Date object' };
    }
    const iso = rawInput.toISOString();
    return { valid: true, date: rawInput, iso, dateOnly: iso.slice(0, 10) };
  }

  // Excel serial number (days since 1899-12-30)
  if (typeof rawInput === 'number' && Number.isFinite(rawInput) && rawInput > 1000 && rawInput < 100000) {
    const ms = Math.round((rawInput - 25569) * 86400 * 1000);
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      const iso = d.toISOString();
      return { valid: true, date: d, iso, dateOnly: iso.slice(0, 10) };
    }
  }

  const raw = String(rawInput).trim();
  if (!raw) {
    return { valid: false, date: null, iso: null, dateOnly: null, reason: 'Empty date' };
  }

  // YYYY-MM-DD or YYYY/MM/DD with optional time
  const ymdMatch = raw.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/,
  );
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    const hour = ymdMatch[4] ? Number(ymdMatch[4]) : 12;
    const min = ymdMatch[5] ? Number(ymdMatch[5]) : 0;
    const sec = ymdMatch[6] ? Number(ymdMatch[6]) : 0;

    // If string has explicit TZ offset or Z, rely on native ISO parser after validating calendar
    if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) {
      const native = new Date(raw);
      if (!Number.isNaN(native.getTime())) {
        const iso = native.toISOString();
        return { valid: true, date: native, iso, dateOnly: iso.slice(0, 10) };
      }
    }

    const built = buildUtcDateIfValid(year, month, day, hour, min, sec);
    if (!built) {
      return { valid: false, date: null, iso: null, dateOnly: null, reason: `Invalid date "${raw}"` };
    }
    const iso = built.toISOString();
    return { valid: true, date: built, iso, dateOnly: iso.slice(0, 10) };
  }

  // DD/MM/YYYY or MM/DD/YYYY or DD-MM-YYYY (optional HH:MM[:SS])
  const dmyMatch = raw.match(
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/,
  );
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) {
      year += year >= 50 ? 1900 : 2000;
    }
    const hour = dmyMatch[4] ? Number(dmyMatch[4]) : 12;
    const min = dmyMatch[5] ? Number(dmyMatch[5]) : 0;
    const sec = dmyMatch[6] ? Number(dmyMatch[6]) : 0;

    let day: number;
    let month: number;
    if (preferredFormat === 'MDY') {
      month = first;
      day = second;
    } else if (preferredFormat === 'DMY' || preferredFormat === 'auto') {
      if (second > 12 && first <= 12) {
        // Unambiguously MM/DD/YYYY even in auto mode
        month = first;
        day = second;
      } else {
        day = first;
        month = second;
      }
    } else {
      day = first;
      month = second;
    }

    const built = buildUtcDateIfValid(year, month, day, hour, min, sec);
    if (!built) {
      return { valid: false, date: null, iso: null, dateOnly: null, reason: `Invalid date "${raw}"` };
    }
    const iso = built.toISOString();
    return { valid: true, date: built, iso, dateOnly: iso.slice(0, 10) };
  }

  // DD MMM YYYY (e.g. 15 Dec 2026 or 15-Dec-2026)
  const namedMonthMatch = raw.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{2,4})$/);
  if (namedMonthMatch) {
    const day = Number(namedMonthMatch[1]);
    const monthKey = namedMonthMatch[2]!.slice(0, 3).toLowerCase();
    const month = MONTH_MAP[monthKey];
    let year = Number(namedMonthMatch[3]);
    if (year < 100) {
      year += year >= 50 ? 1900 : 2000;
    }
    if (month) {
      const built = buildUtcDateIfValid(year, month, day);
      if (built) {
        const iso = built.toISOString();
        return { valid: true, date: built, iso, dateOnly: iso.slice(0, 10) };
      }
    }
  }

  return { valid: false, date: null, iso: null, dateOnly: null, reason: `Unrecognized date "${raw}"` };
}

export interface ParsedLineItem {
  itemName: string;
  quantity: number;
}

export function parseLineItems(rawItems: unknown, rawQuantity: unknown): ParsedLineItem[] {
  if (rawItems === null || rawItems === undefined) return [];
  const text = String(rawItems).trim();
  if (!text) return [];

  const fallbackQty =
    typeof rawQuantity === 'number' && Number.isFinite(rawQuantity) && rawQuantity > 0
      ? rawQuantity
      : typeof rawQuantity === 'string' && /^\d+(?:\.\d+)?$/.test(rawQuantity.trim())
        ? Math.max(0.01, Number(rawQuantity.trim()))
        : 1;

  const parts = text
    .split(/[,;|]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return [];

  return parts.map((part) => {
    // Support "Cappuccino x2" or "Cappuccino (2)"
    const qtySuffix = part.match(/^(.+?)\s*(?:x|\*|×)\s*(\d+(?:\.\d+)?)$/i);
    if (qtySuffix) {
      return {
        itemName: qtySuffix[1]!.trim(),
        quantity: Math.max(0.01, Number(qtySuffix[2]!)),
      };
    }
    const qtyParens = part.match(/^(.+?)\s*\((\d+(?:\.\d+)?)\)$/);
    if (qtyParens) {
      return {
        itemName: qtyParens[1]!.trim(),
        quantity: Math.max(0.01, Number(qtyParens[2]!)),
      };
    }
    return {
      itemName: part,
      quantity: parts.length === 1 ? fallbackQty : 1,
    };
  });
}
