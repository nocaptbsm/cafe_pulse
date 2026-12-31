-- 0005_rls_policies.sql
-- Enables Row Level Security on every user/tenant table and grants least-privilege API access.

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;

-- 1. profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.shares_restaurant_with(id));

DROP POLICY IF EXISTS profiles_insert_policy ON public.profiles;
CREATE POLICY profiles_insert_policy ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS profiles_update_policy ON public.profiles;
CREATE POLICY profiles_update_policy ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- 2. restaurants
ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS restaurants_select_policy ON public.restaurants;
CREATE POLICY restaurants_select_policy ON public.restaurants
  FOR SELECT TO authenticated
  USING (public.is_restaurant_member(id) OR created_by = auth.uid());

DROP POLICY IF EXISTS restaurants_insert_policy ON public.restaurants;
CREATE POLICY restaurants_insert_policy ON public.restaurants
  FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid());

DROP POLICY IF EXISTS restaurants_update_policy ON public.restaurants;
CREATE POLICY restaurants_update_policy ON public.restaurants
  FOR UPDATE TO authenticated
  USING (public.has_restaurant_role(id, ARRAY['owner', 'manager']))
  WITH CHECK (public.has_restaurant_role(id, ARRAY['owner', 'manager']));

DROP POLICY IF EXISTS restaurants_delete_policy ON public.restaurants;
CREATE POLICY restaurants_delete_policy ON public.restaurants
  FOR DELETE TO authenticated
  USING (public.has_restaurant_role(id, ARRAY['owner']));

-- 3. restaurant_members
ALTER TABLE public.restaurant_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS restaurant_members_select_policy ON public.restaurant_members;
CREATE POLICY restaurant_members_select_policy ON public.restaurant_members
  FOR SELECT TO authenticated
  USING (public.is_restaurant_member(restaurant_id));

DROP POLICY IF EXISTS restaurant_members_insert_policy ON public.restaurant_members;
CREATE POLICY restaurant_members_insert_policy ON public.restaurant_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_restaurant_role(restaurant_id, ARRAY['owner', 'manager'])
    OR (
      user_id = auth.uid()
      AND role = 'owner'
      AND EXISTS (
        SELECT 1 FROM public.restaurants r
        WHERE r.id = restaurant_id AND r.created_by = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS restaurant_members_update_policy ON public.restaurant_members;
CREATE POLICY restaurant_members_update_policy ON public.restaurant_members
  FOR UPDATE TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner']))
  WITH CHECK (public.has_restaurant_role(restaurant_id, ARRAY['owner']));

DROP POLICY IF EXISTS restaurant_members_delete_policy ON public.restaurant_members;
CREATE POLICY restaurant_members_delete_policy ON public.restaurant_members
  FOR DELETE TO authenticated
  USING (public.has_restaurant_role(restaurant_id, ARRAY['owner']));

-- Helper macro via DO block for uniform tenant-owned tables
DO $$
DECLARE
  tbl text;
  member_rw_tables text[] := ARRAY[
    'import_mapping_profiles',
    'import_batches',
    'import_rows',
    'customers',
    'customer_consents',
    'orders',
    'order_items',
    'customer_metrics',
    'segment_members',
    'coupon_redemptions'
  ];
  manager_write_tables text[] := ARRAY[
    'customer_segments',
    'whatsapp_accounts',
    'message_templates',
    'campaigns',
    'coupons',
    'automation_rules',
    'automation_executions',
    'message_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY member_rw_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I_select ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_select ON public.%I FOR SELECT TO authenticated USING (public.is_restaurant_member(restaurant_id));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_insert ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_restaurant_member(restaurant_id));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_update ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_update ON public.%I FOR UPDATE TO authenticated USING (public.is_restaurant_member(restaurant_id)) WITH CHECK (public.is_restaurant_member(restaurant_id));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_delete ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_delete ON public.%I FOR DELETE TO authenticated USING (public.has_restaurant_role(restaurant_id, ARRAY[''owner'', ''manager'']));', tbl, tbl);
  END LOOP;

  FOREACH tbl IN ARRAY manager_write_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I_select ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_select ON public.%I FOR SELECT TO authenticated USING (public.is_restaurant_member(restaurant_id));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_insert ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_restaurant_role(restaurant_id, ARRAY[''owner'', ''manager'']));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_update ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_update ON public.%I FOR UPDATE TO authenticated USING (public.has_restaurant_role(restaurant_id, ARRAY[''owner'', ''manager''])) WITH CHECK (public.has_restaurant_role(restaurant_id, ARRAY[''owner'', ''manager'']));', tbl, tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I_delete ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_delete ON public.%I FOR DELETE TO authenticated USING (public.has_restaurant_role(restaurant_id, ARRAY[''owner'', ''manager'']));', tbl, tbl);
  END LOOP;
END
$$;
