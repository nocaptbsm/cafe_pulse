import { describe, expect, it } from 'vitest';
import { DEFAULT_RFM_CONFIG_BY_CAFE_TYPE } from './constants.js';
import {
  parseCurrencyAmount,
  parseFlexibleDate,
  parseLineItems,
  suggestColumnMappings,
} from './import.js';
import { computeCustomerRfm } from './rfm.js';

describe('suggestColumnMappings', () => {
  it('detects detailed transaction headers from common POS exports', () => {
    const result = suggestColumnMappings([
      'Bill_No',
      'Customer_Name',
      'Mobile_Number',
      'Bill_Date',
      'Net_Amount',
      'Items',
    ]);

    expect(result.detectedDatasetType).toBe('detailed_transactions');
    expect(result.mapping).toEqual({
      order_id: 'Bill_No',
      customer_name: 'Customer_Name',
      phone_number: 'Mobile_Number',
      order_date: 'Bill_Date',
      order_amount: 'Net_Amount',
      items: 'Items',
    });
  });

  it('detects basic customer lists without fabricating transaction mode', () => {
    const result = suggestColumnMappings(['Customer ID', 'Guest Name', 'Phone', 'DOB']);
    expect(result.detectedDatasetType).toBe('basic_customers');
    expect(result.mapping.phone_number).toBe('Phone');
    expect(result.mapping.birthday).toBe('DOB');
  });
});

describe('parseCurrencyAmount & parseFlexibleDate & parseLineItems', () => {
  it('cleans INR strings and rejects negatives', () => {
    expect(parseCurrencyAmount('₹ 1,250.50')).toEqual({ valid: true, amount: 1250.5 });
    expect(parseCurrencyAmount('Rs. 340')).toEqual({ valid: true, amount: 340 });
    expect(parseCurrencyAmount('-50').valid).toBe(false);
    expect(parseCurrencyAmount('(200)').valid).toBe(false);
  });

  it('parses DD/MM/YYYY, ISO, and named months reliably', () => {
    expect(parseFlexibleDate('15/12/2026', 'DMY').dateOnly).toBe('2026-12-15');
    expect(parseFlexibleDate('2026-12-15').dateOnly).toBe('2026-12-15');
    expect(parseFlexibleDate('15 Dec 2026').dateOnly).toBe('2026-12-15');
    expect(parseFlexibleDate('31/02/2026', 'DMY').valid).toBe(false);
  });

  it('splits multi-item strings with embedded quantities', () => {
    expect(parseLineItems('Cappuccino x2, Croissant (1)', undefined)).toEqual([
      { itemName: 'Cappuccino', quantity: 2 },
      { itemName: 'Croissant', quantity: 1 },
    ]);
  });
});

describe('computeCustomerRfm', () => {
  const ref = new Date('2026-12-31T12:00:00Z');
  const cfg = DEFAULT_RFM_CONFIG_BY_CAFE_TYPE.specialty_coffee;

  it('classifies champions, one-time, and lost customers accurately', () => {
    const champion = computeCustomerRfm(
      { orderCount: 12, totalSpent: 5200, lastOrderAt: new Date('2026-12-28T12:00:00Z') },
      cfg,
      ref,
    );
    expect(champion.rfmScore).toBe('555');
    expect(champion.segmentKey).toBe('champions');

    const oneTime = computeCustomerRfm(
      { orderCount: 1, totalSpent: 320, lastOrderAt: new Date('2026-12-26T12:00:00Z') },
      cfg,
      ref,
    );
    expect(oneTime.segmentKey).toBe('one_time');

    const dormant = computeCustomerRfm(
      { orderCount: 1, totalSpent: 350, lastOrderAt: new Date('2026-10-01T12:00:00Z') },
      cfg,
      ref,
    );
    expect(dormant.segmentKey).toBe('lost_dormant');
  });
});
