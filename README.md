# CafePulse

Customer intelligence, retention CRM, and consent-first WhatsApp marketing automation built for cafes and restaurants.

## Architecture

- **`apps/web`** — React 19 + Vite + TypeScript + Tailwind CSS v4 frontend (Vercel)
- **`apps/api`** — Node.js + Express + TypeScript + `pg-boss` PostgreSQL worker queue (Render)
- **`packages/shared`** — Shared Zod schemas, E.164 phone normalizer, spreadsheet parsers, and RFM scoring logic
- **`supabase/migrations`** — Multi-tenant PostgreSQL schema + Row Level Security (RLS) policies (`0001`–`0005`)
- **`supabase/local-dev`** — Local PostgreSQL `auth` schema shim (`0000_auth_shim.sql`) for running full RLS locally without Docker

## Core Capabilities

1. **Multi-Tenant Workspaces & RLS:** Strict PostgreSQL Row Level Security + backend workspace membership checks (`owner`, `manager`, `staff`), plus Platform Admin controls.
2. **Smart POS & Customer Imports:** `.csv`, `.tsv`, and `.xlsx` upload with auto-column mapping, reusable mapping profiles, dry-run validation preview, downloadable issues CSV, duplicate `order_id`/fingerprint protection, and import-level consent attestation.
3. **Honest Customer Intelligence:** Separates `basic_only` customer lists from `detailed_transactions` (never fabricating spend or inactivity metrics), computes deterministic RFM scores and per-cafe segments (`Champions`, `Potential Loyalists`, `At-Risk`, `One-Time`, `Lost / Dormant`).
4. **WhatsApp Cloud API & Sandbox:** AES-256-GCM encrypted token storage, official Meta Cloud API adapter + local Sandbox/Mock adapter, `X-Hub-Signature-256` webhook verification, `STOP` opt-out automation, and `pg-boss` queue dispatch with send-time consent and frequency cooldown guards.
5. **Campaigns, Counter Coupons & Automations:** Live audience eligibility estimation, redeemable coupons (`staff_manual` counter verification + `pos_import_match`), and lifecycle automations (`welcome`, `birthday`, `second_visit`, `win_back`, `loyalty_milestone`, `high_value`).
6. **Outcome Attribution & DPDP Compliance:** Separates verified coupon attribution from 14-day return windows, and provides portable DPDP guest JSON export, PII anonymization, full deletion, and 90-day raw import row purging.

## Local Development

### Prerequisites

- Node.js 22+ (tested on v25.9.0)
- PostgreSQL 16+ running locally (`cafepulse_dev` and `cafepulse_test`)

### Setup

```bash
cp .env.example .env
createdb cafepulse_dev
createdb cafepulse_test

npm install
npm run build
npm run db:migrate
npm run dev
```

- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:4000`

### Switching to Supabase + Vercel + Render in Production

Because CafePulse runs a long-lived `pg-boss` worker for scheduled WhatsApp campaigns and hourly lifecycle automations (plus 15 MB spreadsheet uploads), deploy the **frontend on Vercel**, the **backend API + worker on Render** (using [render.yaml](render.yaml)), and **PostgreSQL + Auth on Supabase**:

1. **Supabase (Database & Auth):**
   - Run `supabase/migrations/0001` through `0005` in Supabase SQL Editor (or via `DATABASE_URL=... npm run db:migrate`). Do **not** apply `supabase/local-dev/0000_auth_shim.sql` on Supabase.
   - Copy your Project URL, Anon Key, JWT Secret, and Pooled Postgres Connection String (`DATABASE_URL`).
2. **Render (Backend API + `pg-boss` Worker):**
   - Create a Blueprint or Web Service from `nocaptbsm/cafe_pulse` using `render.yaml`.
   - Set `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_JWT_SECRET`, `CORS_ORIGIN` (your Vercel URL), `PLATFORM_ADMIN_EMAILS`, and `META_APP_SECRET` (when enabling live WhatsApp Cloud API).
3. **Vercel (Frontend SPA):**
   - Import `nocaptbsm/cafe_pulse` on Vercel leaving **Root Directory** as `.` (repo root — configured automatically by `vercel.json`).
   - Add Environment Variables on Vercel:
     - `VITE_API_URL=https://<your-render-service>.onrender.com`
     - `VITE_AUTH_MODE=supabase`
     - `VITE_SUPABASE_URL=https://<your-project>.supabase.co`
     - `VITE_SUPABASE_ANON_KEY=<your-anon-key>`
   - Deploy. `vercel.json` builds `@cafepulse/shared` and `@cafepulse/web` into `apps/web/dist` and handles SPA route rewrites cleanly.

## Verification

```bash
npm run build
npm run typecheck
npm run test
```
