import { describe, expect, it } from 'vitest';
import { normalizePhoneNumber } from './phone.js';
import { createRestaurantSchema } from './schemas.js';

describe('normalizePhoneNumber', () => {
  it('normalizes 10-digit Indian mobile numbers with default +91', () => {
    expect(normalizePhoneNumber('9876543210')).toEqual({ valid: true, e164: '+919876543210' });
    expect(normalizePhoneNumber('098765-43210')).toEqual({ valid: true, e164: '+919876543210' });
    expect(normalizePhoneNumber('91 98765 43210')).toEqual({ valid: true, e164: '+919876543210' });
  });

  it('preserves explicit international E.164 numbers', () => {
    expect(normalizePhoneNumber('+1 (415) 555-2671')).toEqual({ valid: true, e164: '+14155552671' });
  });

  it('rejects Excel scientific notation and malformed digits', () => {
    const sci = normalizePhoneNumber('9.87654E+09');
    expect(sci.valid).toBe(false);
    expect(sci.reason).toContain('Scientific notation');

    expect(normalizePhoneNumber('12345').valid).toBe(false);
    expect(normalizePhoneNumber('').valid).toBe(false);
  });
});

describe('createRestaurantSchema', () => {
  it('applies Indian F&B defaults cleanly', () => {
    const parsed = createRestaurantSchema.parse({ name: 'Cafe Aroma' });
    expect(parsed.defaultCountryCode).toBe('+91');
    expect(parsed.currencyCode).toBe('INR');
    expect(parsed.timezone).toBe('Asia/Kolkata');
    expect(parsed.messagingCooldownHours).toBe(72);
  });
});
