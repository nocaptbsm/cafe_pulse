-- 0002_customers_consents_and_imports.sql

CREATE TABLE IF NOT EXISTS public.import_mapping_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name text NOT NULL,
  dataset_type text NOT NULL CHECK (dataset_type IN ('basic_customers', 'detailed_transactions')),
  column_mappings jsonb NOT NULL DEFAULT '{}'::jsonb,
  date_format text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, name)
);

CREATE TRIGGER trg_import_mapping_profiles_updated_at
  BEFORE UPDATE ON public.import_mapping_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  mapping_profile_id uuid REFERENCES public.import_mapping_profiles(id) ON DELETE SET NULL,
  file_name text NOT NULL,
  file_size_bytes integer,
  dataset_type text NOT NULL CHECK (dataset_type IN ('basic_customers', 'detailed_transactions')),
  status text NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded', 'validated', 'processing', 'completed', 'failed')),
  consent_attested boolean NOT NULL DEFAULT false,
  consent_source text,
  total_rows integer NOT NULL DEFAULT 0,
  valid_rows integer NOT NULL DEFAULT 0,
  warning_rows integer NOT NULL DEFAULT 0,
  error_rows integer NOT NULL DEFAULT 0,
  imported_customers_count integer NOT NULL DEFAULT 0,
  imported_orders_count integer NOT NULL DEFAULT 0,
  column_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_import_batches_restaurant_created
  ON public.import_batches(restaurant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  external_customer_id text,
  full_name text,
  phone_e164 text NOT NULL,
  raw_phone text,
  email text,
  birthday date,
  analytics_scope text NOT NULL DEFAULT 'basic_only'
    CHECK (analytics_scope IN ('basic_only', 'transactions')),
  consent_status text NOT NULL DEFAULT 'pending'
    CHECK (consent_status IN ('opted_in', 'pending', 'opted_out')),
  last_marketing_sent_at timestamptz,
  first_import_batch_id uuid REFERENCES public.import_batches(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, phone_e164)
);

CREATE INDEX IF NOT EXISTS idx_customers_restaurant_consent
  ON public.customers(restaurant_id, consent_status);

CREATE INDEX IF NOT EXISTS idx_customers_restaurant_birthday
  ON public.customers(restaurant_id, birthday)
  WHERE birthday IS NOT NULL;

CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  import_batch_id uuid NOT NULL REFERENCES public.import_batches(id) ON DELETE CASCADE,
  row_number integer NOT NULL,
  status text NOT NULL CHECK (status IN ('valid', 'warning', 'error', 'skipped_duplicate')),
  raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  normalized_data jsonb,
  error_messages text[] NOT NULL DEFAULT ARRAY[]::text[],
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_import_rows_batch_status
  ON public.import_rows(import_batch_id, status);

CREATE TABLE IF NOT EXISTS public.customer_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  source text NOT NULL,
  purpose text NOT NULL DEFAULT 'whatsapp_promotional_campaigns',
  evidence_note text,
  recorded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_consents_customer_recorded
  ON public.customer_consents(restaurant_id, customer_id, recorded_at DESC);
