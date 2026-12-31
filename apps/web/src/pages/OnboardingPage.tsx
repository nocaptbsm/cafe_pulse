import { CAFE_TYPES, type CafeType } from '@cafepulse/shared/constants';
import { ArrowRight, Coffee } from 'lucide-react';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { useAuth } from '../lib/auth';

const CAFE_TYPE_LABELS: Record<CafeType, { title: string; hint: string }> = {
  specialty_coffee: {
    title: 'Specialty Coffee Bar',
    hint: 'Frequent visits · 21-day win-back threshold',
  },
  bakery_cafe: {
    title: 'Bakery & Patisserie Cafe',
    hint: 'Moderate cadence · 30-day win-back threshold',
  },
  casual_dining: {
    title: 'Casual Dining Restaurant',
    hint: 'Higher ticket · 45-day win-back threshold',
  },
  quick_service: {
    title: 'Quick Service / Takeaway',
    hint: 'High frequency · 21-day win-back threshold',
  },
  roastery: {
    title: 'Coffee Roastery / Beans',
    hint: 'Replenishment cycle · 45-day win-back threshold',
  },
  other: {
    title: 'Other Hospitality Venue',
    hint: 'Balanced defaults · 30-day win-back threshold',
  },
};

export function OnboardingPage() {
  const { token, refreshProfile, setActiveRestaurantId, restaurants } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [cafeType, setCafeType] = useState<CafeType>('specialty_coffee');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');
  const [currencyCode, setCurrencyCode] = useState('INR');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [messagingCooldownHours, setMessagingCooldownHours] = useState(72);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreateCafe(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ restaurant: { id: string } }>('/api/v1/restaurants', {
        method: 'POST',
        token,
        body: {
          name,
          cafeType,
          defaultCountryCode,
          currencyCode,
          timezone,
          messagingCooldownHours: Number(messagingCooldownHours),
        },
      });
      await refreshProfile(token);
      setActiveRestaurantId(res.restaurant.id);
      navigate('/overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create cafe workspace');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2] py-12 px-4 sm:px-6 flex items-center justify-center">
      <div className="w-full max-w-2xl rounded-3xl border border-[#E8DFD3] bg-white p-8 sm:p-10 shadow-sm">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#2C1E16] flex items-center justify-center">
              <Coffee className="h-5 w-5 text-[#E59853]" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold text-[#241913]">
                Set up your cafe workspace
              </h1>
              <p className="text-sm text-[#6D5B4C]">
                Calibrates phone normalization, RFM thresholds, and anti-spam frequency caps.
              </p>
            </div>
          </div>
          {restaurants.length > 0 && (
            <button
              type="button"
              onClick={() => navigate('/overview')}
              className="text-xs font-semibold text-[#7B6859] hover:text-[#241913]"
            >
              Back to dashboard
            </button>
          )}
        </div>

        {error && (
          <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleCreateCafe(e)} className="space-y-6">
          <div>
            <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
              Cafe / Restaurant Name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Cafe Aroma"
              className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#B45309]/30"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#5C4B3E] mb-2">
              Cafe Type (sets initial RFM &amp; inactivity thresholds)
            </label>
            <div className="grid sm:grid-cols-2 gap-2.5">
              {CAFE_TYPES.map((type) => {
                const selected = cafeType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setCafeType(type)}
                    className={`text-left rounded-xl border p-3.5 transition-all ${
                      selected
                        ? 'border-[#B45309] bg-[#FDF6ED] ring-1 ring-[#B45309]'
                        : 'border-[#E5DACB] bg-white hover:bg-[#FAF7F2]'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[#241913]">
                      {CAFE_TYPE_LABELS[type].title}
                    </div>
                    <div className="text-xs text-[#7B6859] mt-0.5">
                      {CAFE_TYPE_LABELS[type].hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Country Prefix
              </label>
              <input
                type="text"
                value={defaultCountryCode}
                onChange={(e) => setDefaultCountryCode(e.target.value)}
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2.5 text-sm font-mono-code"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Currency
              </label>
              <input
                type="text"
                maxLength={3}
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())}
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2.5 text-sm font-mono-code"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Cooldown (hrs)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={messagingCooldownHours}
                onChange={(e) => setMessagingCooldownHours(Number(e.target.value))}
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2.5 text-sm font-mono-code"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Timezone
              </label>
              <input
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3 py-2.5 text-sm font-mono-code"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#2C1E16] px-5 py-3.5 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-60 transition-colors"
          >
            {submitting ? 'Provisioning workspace...' : 'Create Workspace & Seed Segments'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
