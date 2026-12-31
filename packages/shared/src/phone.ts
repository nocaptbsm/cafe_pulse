export interface NormalizedPhoneResult {
  valid: boolean;
  e164: string | null;
  reason?: string;
}

/**
 * Normalizes messy POS phone numbers into strict E.164 format.
 * Defaults to India (+91) when a 10-digit local mobile number is provided.
 */
export function normalizePhoneNumber(
  rawInput: string | number | null | undefined,
  defaultCountryCode = '+91',
): NormalizedPhoneResult {
  if (rawInput === null || rawInput === undefined) {
    return { valid: false, e164: null, reason: 'Missing phone number' };
  }

  const raw = String(rawInput).trim();
  if (!raw) {
    return { valid: false, e164: null, reason: 'Empty phone number' };
  }

  // Reject obviously corrupted numeric placeholders or scientific notation from Excel
  if (/[eE][+-]?\d+/.test(raw)) {
    return {
      valid: false,
      e164: null,
      reason: 'Scientific notation detected in phone column (reformat Excel column as Text)',
    };
  }

  const hasLeadingPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');

  if (!digits) {
    return { valid: false, e164: null, reason: 'No digits found in phone number' };
  }

  const cleanCc = defaultCountryCode.replace(/\D/g, '') || '91';

  // Handle 00 international prefix (e.g. 00919876543210)
  if (!hasLeadingPlus && digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }

  let e164Digits: string;

  if (hasLeadingPlus) {
    e164Digits = digits;
  } else if (cleanCc === '91') {
    // Strip domestic trunk 0 prefix (e.g. 09876543210 -> 9876543210)
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    if (digits.length === 10) {
      if (!/^[6-9]\d{9}$/.test(digits)) {
        return {
          valid: false,
          e164: null,
          reason: 'Invalid 10-digit Indian mobile number',
        };
      }
      e164Digits = `91${digits}`;
    } else if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits.slice(2))) {
      e164Digits = digits;
    } else {
      return {
        valid: false,
        e164: null,
        reason: `Unexpected phone length (${digits.length} digits)`,
      };
    }
  } else {
    if (digits.length === 10) {
      e164Digits = `${cleanCc}${digits}`;
    } else if (digits.length >= 8 && digits.length <= 15) {
      e164Digits = digits;
    } else {
      return {
        valid: false,
        e164: null,
        reason: `Unexpected phone length (${digits.length} digits)`,
      };
    }
  }

  if (e164Digits.length < 8 || e164Digits.length > 15) {
    return {
      valid: false,
      e164: null,
      reason: 'E.164 number must contain 8 to 15 digits',
    };
  }

  return {
    valid: true,
    e164: `+${e164Digits}`,
  };
}
