-- 0001_core_tenancy_and_profiles.sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  full_name text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.restaurants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text UNIQUE NOT NULL,
  cafe_type text NOT NULL DEFAULT 'specialty_coffee'
    CHECK (cafe_type IN ('specialty_coffee', 'bakery_cafe', 'casual_dining', 'quick_service', 'roastery', 'other')),
  default_country_code text NOT NULL DEFAULT '+91',
  currency_code char(3) NOT NULL DEFAULT 'INR',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  subscription_tier text NOT NULL DEFAULT 'starter'
    CHECK (subscription_tier IN ('starter', 'growth', 'premium')),
  rfm_config jsonb NOT NULL DEFAULT '{
    "recencyDays": [7, 14, 30, 60],
    "frequencyMin": [12, 6, 3, 2],
    "monetaryMin": [5000, 2500, 1000, 400],
    "inactivityWinbackDays": 21
  }'::jsonb,
  messaging_cooldown_hours integer NOT NULL DEFAULT 72 CHECK (messaging_cooldown_hours >= 1),
  analytics_scope text NOT NULL DEFAULT 'none'
    CHECK (analytics_scope IN ('none', 'basic_only', 'transactions', 'full_items')),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_restaurants_updated_at
  BEFORE UPDATE ON public.restaurants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.restaurant_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'staff'
    CHECK (role IN ('owner', 'manager', 'staff')),
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_restaurant_members_user_id
  ON public.restaurant_members(user_id);

CREATE INDEX IF NOT EXISTS idx_restaurant_members_restaurant_id
  ON public.restaurant_members(restaurant_id);

CREATE TRIGGER trg_restaurant_members_updated_at
  BEFORE UPDATE ON public.restaurant_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Security-definer membership helpers prevent infinite recursion inside RLS policies.
CREATE OR REPLACE FUNCTION public.is_restaurant_member(target_restaurant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members rm
    WHERE rm.restaurant_id = target_restaurant_id
      AND rm.user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.has_restaurant_role(target_restaurant_id uuid, allowed_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members rm
    WHERE rm.restaurant_id = target_restaurant_id
      AND rm.user_id = auth.uid()
      AND rm.role = ANY (allowed_roles)
  );
$$;

CREATE OR REPLACE FUNCTION public.shares_restaurant_with(target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.restaurant_members me
    JOIN public.restaurant_members other
      ON me.restaurant_id = other.restaurant_id
    WHERE me.user_id = auth.uid()
      AND other.user_id = target_user_id
  );
$$;
