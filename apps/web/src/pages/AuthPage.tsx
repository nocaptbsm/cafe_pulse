import { Coffee, ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';
import { useAuth } from '../lib/auth';

export function AuthPage() {
  const { login, register, authMode } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        const res = await register(email, password, fullName);
        if (res.requiresEmailConfirmation) {
          setNotice(
            'Account created! Check your email inbox for the Supabase confirmation link, then sign in.',
          );
          setMode('login');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-[#FAF7F2]">
      <div className="hidden lg:flex flex-col justify-between bg-[#2C1E16] text-[#FAF7F2] p-12">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#3D2B20] flex items-center justify-center border border-[#543B2D]">
            <Coffee className="h-5 w-5 text-[#E59853]" />
          </div>
          <span className="font-display text-2xl font-bold tracking-tight">CafePulse</span>
        </div>

        <div className="max-w-md space-y-6">
          <h1 className="font-display text-4xl leading-tight font-semibold">
            Turn existing cafe customer data into repeat visits.
          </h1>
          <p className="text-[#D8C8B8] text-base leading-relaxed">
            Organize messy POS exports, uncover real spending and visit patterns with explainable
            RFM segments, and reach opted-in guests on WhatsApp with measurable offers.
          </p>
          <div className="rounded-2xl border border-[#463226] bg-[#36251C] p-5 space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F5C087]">
              <ShieldCheck className="h-4 w-4" />
              Consent-First &amp; Multi-Tenant Isolated
            </div>
            <p className="text-xs text-[#CBB8A6] leading-relaxed">
              Every cafe workspace is protected with PostgreSQL Row Level Security and strict
              opt-in consent tracking separated from billing data.
            </p>
          </div>
        </div>

        <div className="text-xs text-[#A89380]">
          Phase 1 Workspace &amp; Multi-Tenant Foundation · Mode:{' '}
          <span className="font-mono-code text-[#E59853]">{authMode}</span>
        </div>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md rounded-3xl border border-[#E8DFD3] bg-white p-8 shadow-sm">
          <div className="flex items-center gap-2.5 lg:hidden mb-6">
            <Coffee className="h-6 w-6 text-[#B45309]" />
            <span className="font-display text-xl font-bold">CafePulse</span>
          </div>

          <div className="flex rounded-xl bg-[#F4EFE7] p-1 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-sm font-semibold transition-all ${
                mode === 'register'
                  ? 'bg-white text-[#241913] shadow-sm'
                  : 'text-[#6D5B4C] hover:text-[#241913]'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-sm font-semibold transition-all ${
                mode === 'login'
                  ? 'bg-white text-[#241913] shadow-sm'
                  : 'text-[#6D5B4C] hover:text-[#241913]'
              }`}
            >
              Sign In
            </button>
          </div>

          <h2 className="font-display text-2xl font-bold text-[#241913]">
            {mode === 'register' ? 'Start your cafe workspace' : 'Welcome back'}
          </h2>
          <p className="text-sm text-[#6D5B4C] mt-1 mb-6">
            {mode === 'register'
              ? 'Create an owner account to set up your first cafe.'
              : 'Sign in to manage customer insights and retention campaigns.'}
          </p>

          {notice && (
            <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              {notice}
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Mehta"
                  className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#B45309]/30"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Work Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@cafearoma.in"
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#B45309]/30"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5C4B3E] mb-1.5">
                Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full rounded-xl border border-[#DFD3C3] bg-[#FAF7F2] px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#B45309]/30"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-[#2C1E16] px-4 py-3 text-sm font-semibold text-[#FAF7F2] hover:bg-[#3F2C21] disabled:opacity-60 transition-colors"
            >
              {submitting
                ? 'Please wait...'
                : mode === 'register'
                  ? 'Create Account'
                  : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
