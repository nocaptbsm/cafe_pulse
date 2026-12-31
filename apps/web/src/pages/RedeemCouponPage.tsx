import { CheckCircle2, Search, Ticket } from 'lucide-react';
import React, { useState } from 'react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';
import { invalidateRestaurantCache, useCachedQuery } from '../lib/cache';

interface CouponRow {
  id: string;
  code: string;
  discountType: string;
  discountValue: number;
  description: string | null;
  campaignName: string | null;
  redemptionCount: number;
  attributedRevenue: number;
}

interface LookupResult {
  eligible: boolean;
  reasons: string[];
  coupon: {
    id: string;
    code: string;
    discountType: string;
    discountValue: number;
    description: string | null;
    totalRedemptions: number;
  };
  customerMatch: {
    id: string;
    fullName: string | null;
    phoneE164: string;
    alreadyRedeemed: boolean;
  } | null;
}

export function RedeemCouponPage() {
  const { activeRestaurant, token } = useAuth();
  const [code, setCode] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [orderAmount, setOrderAmount] = useState('');
  const [notes, setNotes] = useState('');

  const [lookup, setLookup] = useState<LookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const { data: couponsData, reload: loadCoupons } = useCachedQuery<{ coupons: CouponRow[] }>(
    activeRestaurant ? `r:${activeRestaurant.id}:coupons` : null,
    () =>
      apiRequest<{ coupons: CouponRow[] }>(
        `/api/v1/restaurants/${activeRestaurant!.id}/coupons`,
        { token },
      ),
    { enabled: Boolean(activeRestaurant && token), staleTimeMs: 30_000 },
  );
  const coupons = couponsData?.coupons ?? [];

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRestaurant || !token) return;
    setError(null);
    setSuccess(null);
    setLookup(null);

    try {
      const res = await apiRequest<LookupResult>(
        `/api/v1/restaurants/${activeRestaurant.id}/coupons/lookup`,
        {
          method: 'POST',
          token,
          body: {
            code,
            phoneNumber: phoneNumber.trim() || undefined,
          },
        },
      );
      setLookup(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Coupon lookup failed');
    }
  }

  async function handleConfirmRedeem() {
    if (!activeRestaurant || !token || !lookup) return;
    setError(null);
    setSuccess(null);

    try {
      const res = await apiRequest<{ redemption: { code: string } }>(
        `/api/v1/restaurants/${activeRestaurant.id}/coupons/redeem`,
        {
          method: 'POST',
          token,
          body: {
            code: lookup.coupon.code,
            phoneNumber: phoneNumber.trim() || undefined,
            orderAmount: orderAmount.trim() ? Number(orderAmount) : null,
            notes: notes.trim() || undefined,
          },
        },
      );
      setSuccess(`Redeemed coupon ${res.redemption.code} cleanly.`);
      setLookup(null);
      setCode('');
      setPhoneNumber('');
      setOrderAmount('');
      setNotes('');
      invalidateRestaurantCache(activeRestaurant.id);
      await loadCoupons();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to redeem coupon');
    }
  }

  const currency = activeRestaurant?.currencyCode ?? 'INR';

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-[#241913]">Counter Coupon Redemption</h1>
        <p className="text-sm text-[#6D5B4C] mt-1">
          Verify WhatsApp campaign offers at the cafe counter and attribute return visits in
          seconds.
        </p>
      </div>

      {success && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-700" />
          <span>{success}</span>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Ticket className="h-4 w-4 text-[#B45309]" />
            <h2 className="font-display text-lg font-bold">Verify &amp; Redeem Code</h2>
          </div>

          <form onSubmit={(e) => void handleLookup(e)} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                Coupon Code
              </label>
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="COMEBACK20"
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm font-mono-code"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1">
                Guest Phone (recommended for single-use &amp; revenue attribution)
              </label>
              <input
                type="text"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="9876543210"
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm font-mono-code"
              />
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-xl bg-[#2C1E16] px-4 py-2.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21]"
            >
              <Search className="h-4 w-4" />
              Verify Coupon
            </button>
          </form>

          {lookup && (
            <div className="rounded-2xl border border-[#E5C9A8] bg-[#FDF6ED] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-mono-code font-bold text-base">{lookup.coupon.code}</div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    lookup.eligible ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                  }`}
                >
                  {lookup.eligible ? 'Eligible' : 'Not Eligible'}
                </span>
              </div>

              <div className="text-xs text-[#5C4B3E]">
                {lookup.coupon.description ||
                  `${lookup.coupon.discountValue} (${lookup.coupon.discountType})`}
              </div>

              {lookup.customerMatch && (
                <div className="text-xs text-[#241913]">
                  Guest: <strong>{lookup.customerMatch.fullName || 'Guest'}</strong> (
                  {lookup.customerMatch.phoneE164})
                </div>
              )}

              {lookup.reasons.length > 0 && (
                <div className="text-xs text-red-700">{lookup.reasons.join('; ')}</div>
              )}

              {lookup.eligible && (
                <div className="space-y-2.5 pt-2 border-t border-[#E5C9A8]">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={orderAmount}
                      onChange={(e) => setOrderAmount(e.target.value)}
                      placeholder={`Bill amount (${currency})`}
                      className="rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 text-xs font-mono-code"
                    />
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Counter note (optional)"
                      className="rounded-xl border border-[#DFD3C3] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleConfirmRedeem()}
                    className="w-full rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    Confirm Redemption
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#E8DFD3] bg-white p-6 space-y-4">
          <h2 className="font-display text-lg font-bold">Active &amp; Past Coupons</h2>
          {coupons.length === 0 ? (
            <div className="text-sm text-[#7B6859]">
              Attach a coupon when launching a campaign to start tracking counter &amp; POS
              redemptions.
            </div>
          ) : (
            <div className="space-y-2.5">
              {coupons.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-xl border border-[#EFE7DB] bg-[#FAF7F2] px-4 py-3 text-xs"
                >
                  <div>
                    <div className="font-mono-code font-bold text-sm text-[#241913]">{c.code}</div>
                    <div className="text-[#6D5B4C]">
                      {c.campaignName ? `Campaign: ${c.campaignName}` : 'Standalone coupon'}
                    </div>
                  </div>
                  <div className="text-right font-mono-code">
                    <div className="font-bold text-[#241913]">{c.redemptionCount} redeemed</div>
                    <div className="text-[#7B6859]">
                      {currency} {c.attributedRevenue.toFixed(0)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
