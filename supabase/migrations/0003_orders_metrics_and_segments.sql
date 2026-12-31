-- 0003_orders_metrics_and_segments.sql

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  import_batch_id uuid REFERENCES public.import_batches(id) ON DELETE SET NULL,
  external_order_id text,
  dedupe_fingerprint text,
  order_date timestamptz NOT NULL,
  order_amount numeric(12,2) NOT NULL CHECK (order_amount >= 0),
  currency_code char(3) NOT NULL DEFAULT 'INR',
  coupon_code_used text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_external_id
  ON public.orders(restaurant_id, external_order_id)
  WHERE external_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_fingerprint
  ON public.orders(restaurant_id, dedupe_fingerprint)
  WHERE external_order_id IS NULL AND dedupe_fingerprint IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_restaurant_customer_date
  ON public.orders(restaurant_id, customer_id, order_date DESC);

CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  item_name text NOT NULL,
  category text,
  quantity numeric(10,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price numeric(12,2),
  line_total numeric(12,2),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id
  ON public.order_items(order_id);

CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_item
  ON public.order_items(restaurant_id, item_name);

CREATE TABLE IF NOT EXISTS public.customer_metrics (
  customer_id uuid PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  total_spent numeric(12,2) NOT NULL DEFAULT 0,
  order_count integer NOT NULL DEFAULT 0,
  aov numeric(12,2) NOT NULL DEFAULT 0,
  first_order_at timestamptz,
  last_order_at timestamptz,
  recency_days integer,
  rfm_r smallint CHECK (rfm_r BETWEEN 1 AND 5),
  rfm_f smallint CHECK (rfm_f BETWEEN 1 AND 5),
  rfm_m smallint CHECK (rfm_m BETWEEN 1 AND 5),
  rfm_score text,
  segment_key text,
  metrics_computed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customer_metrics_restaurant_segment
  ON public.customer_metrics(restaurant_id, segment_key);

CREATE INDEX IF NOT EXISTS idx_customer_metrics_restaurant_last_order
  ON public.customer_metrics(restaurant_id, last_order_at DESC);

CREATE TABLE IF NOT EXISTS public.customer_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  key text NOT NULL,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  suggested_strategy text,
  customer_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, key)
);

CREATE TRIGGER trg_customer_segments_updated_at
  BEFORE UPDATE ON public.customer_segments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.segment_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  segment_id uuid NOT NULL REFERENCES public.customer_segments(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  matched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (segment_id, customer_id)
);

CREATE INDEX IF NOT EXISTS idx_segment_members_restaurant_segment
  ON public.segment_members(restaurant_id, segment_id);
