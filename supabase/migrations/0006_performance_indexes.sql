-- 0006_performance_indexes.sql
-- Adds composite indexes for high-frequency tenant dashboard, analytics, customer, and automation queries.

CREATE INDEX IF NOT EXISTS idx_customers_restaurant_scope
  ON public.customers(restaurant_id, analytics_scope);

CREATE INDEX IF NOT EXISTS idx_customers_restaurant_created
  ON public.customers(restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_restaurant_order_date
  ON public.orders(restaurant_id, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_message_logs_restaurant_customer_status_sent
  ON public.message_logs(restaurant_id, customer_id, status, sent_at)
  WHERE sent_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_segments_restaurant_order
  ON public.customer_segments(restaurant_id, is_system DESC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_automation_rules_restaurant_created
  ON public.automation_rules(restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_executions_restaurant_executed
  ON public.automation_executions(restaurant_id, executed_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_executions_rule_status
  ON public.automation_executions(automation_rule_id, status);

CREATE INDEX IF NOT EXISTS idx_message_templates_restaurant_created
  ON public.message_templates(restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_coupons_campaign_created
  ON public.coupons(campaign_id, created_at ASC)
  WHERE campaign_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_coupons_restaurant_created
  ON public.coupons(restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon_id
  ON public.coupon_redemptions(coupon_id);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_restaurant_order
  ON public.coupon_redemptions(restaurant_id, order_id)
  WHERE order_id IS NOT NULL;
