import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://localhost:5432/cafepulse_test';
process.env.DATABASE_URL = TEST_DB_URL;
process.env.NODE_ENV = 'test';
process.env.AUTH_MODE = 'local';

const { createApp } = await import('../src/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { closeSharedPool, getPool, withSystemContext } = await import('../src/db/pool.js');

const app = createApp();

function getTodayKolkataYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

describe('Phase 6 & 7: Lifecycle Automations & Outcome Analytics', () => {
  beforeAll(async () => {
    await runMigrations(TEST_DB_URL);
  });

  beforeEach(async () => {
    const pool = getPool();
    await pool.query(`
      TRUNCATE TABLE
        public.message_logs,
        public.automation_executions,
        public.automation_rules,
        public.coupon_redemptions,
        public.coupons,
        public.campaigns,
        public.message_templates,
        public.whatsapp_accounts,
        public.segment_members,
        public.customer_segments,
        public.customer_metrics,
        public.order_items,
        public.orders,
        public.customer_consents,
        public.import_rows,
        public.customers,
        public.import_batches,
        public.import_mapping_profiles,
        public.restaurant_members,
        public.restaurants,
        public.profiles,
        auth.users
      RESTART IDENTITY CASCADE;
    `);
  });

  afterAll(async () => {
    await closeSharedPool();
  });

  it('evaluates birthday and win-back rules with cooldown protection, idempotency, and computes separated attribution analytics', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'owner@roast.in', password: 'Password123!', fullName: 'Roast Owner' })
      .expect(201);
    const token = reg.body.accessToken as string;

    const cafe = await request(app)
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Roast Lab', cafeType: 'specialty_coffee', messagingCooldownHours: 72 })
      .expect(201);
    const restaurantId = cafe.body.restaurant.id as string;

    await request(app)
      .put(`/api/v1/restaurants/${restaurantId}/whatsapp`)
      .set('Authorization', `Bearer ${token}`)
      .send({ providerMode: 'mock', phoneNumberId: 'mock-roast-1' })
      .expect(200);

    const tplRes = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/whatsapp/templates`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const templateId = tplRes.body.templates[0].id as string;

    const todayKolkata = getTodayKolkataYmd();
    const birthdaySameMonthDay = `1995-${todayKolkata.slice(5)}`;
    const days35Ago = new Date(Date.now() - 35 * 86_400_000).toISOString().slice(0, 10);
    const days40Ago = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);

    // Import Rahul (birthday today + 2 old orders 35d ago -> matches BOTH birthday & win-back)
    // and Aman (1 old order 40d ago -> matches win-back only)
    const optedInCsv = [
      'Name,Phone,Bill_Date,Net_Amount,Bill_No,DOB',
      `Rahul Sharma,9876543210,${days40Ago},450,B-1,${birthdaySameMonthDay}`,
      `Rahul Sharma,9876543210,${days35Ago},550,B-2,${birthdaySameMonthDay}`,
      `Aman Verma,9811122233,${days40Ago},350,B-3,`,
    ].join('\n');

    const p1 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${token}`)
      .field('datasetType', 'detailed_transactions')
      .field(
        'columnMapping',
        JSON.stringify({
          customer_name: 'Name',
          phone_number: 'Phone',
          order_date: 'Bill_Date',
          order_amount: 'Net_Amount',
          order_id: 'Bill_No',
          birthday: 'DOB',
        }),
      )
      .attach('file', Buffer.from(optedInCsv, 'utf8'), 'guests.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/${p1.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ consentPosture: 'opted_in', consentSource: 'POS loyalty consent' })
      .expect(200);

    // Add a pending guest who should never be triggered by automations
    const pendingCsv = `Name,Phone,Bill_Date,Net_Amount,Bill_No\nPending Guest,9822233344,${days40Ago},500,B-9`;
    const p2 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${token}`)
      .field('datasetType', 'detailed_transactions')
      .field(
        'columnMapping',
        JSON.stringify({
          customer_name: 'Name',
          phone_number: 'Phone',
          order_date: 'Bill_Date',
          order_amount: 'Net_Amount',
          order_id: 'Bill_No',
        }),
      )
      .attach('file', Buffer.from(pendingCsv, 'utf8'), 'pending.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/imports/${p2.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${token}`)
      .send({ consentPosture: 'pending' })
      .expect(200);

    // Create Birthday Rule + Win-Back Rule (with coupon)
    const bdayRule = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/automations`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Birthday Treat',
        triggerType: 'birthday',
        templateId,
        isActive: true,
        coupon: {
          code: 'BDAYCAKE',
          discountType: 'free_item',
          discountValue: 0,
          description: 'Free pastry on your birthday',
          isSingleUsePerCustomer: true,
        },
      })
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/automations`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Win-Back 21d',
        triggerType: 'win_back',
        templateId,
        isActive: true,
        config: { inactivityDays: 21 },
        coupon: {
          code: 'MISSYOU15',
          discountType: 'percentage',
          discountValue: 15,
          description: '15% off comeback visit',
          isSingleUsePerCustomer: true,
        },
      })
      .expect(201);

    // Run automations: Birthday fires for Rahul, Win-Back skips Rahul (cooldown) & fires for Aman!
    const run1 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/automations/run`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(run1.body.rulesEvaluated).toBe(2);
    expect(run1.body.triggeredCount).toBe(2);
    expect(run1.body.skippedCooldownCount).toBe(1);
    expect(run1.body.dispatchedResults).toEqual(['sent', 'sent']);

    // Second immediate run is completely idempotent
    const run2 = await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/automations/run`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(run2.body.triggeredCount).toBe(0);

    // Pause birthday rule cleanly
    await request(app)
      .patch(`/api/v1/restaurants/${restaurantId}/automations/${bdayRule.body.rule.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false })
      .expect(200);

    const autoList = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/automations`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(autoList.body.rules).toHaveLength(2);
    expect(autoList.body.recentExecutions).toHaveLength(3);

    // Redeem BDAYCAKE for Rahul (direct coupon attribution) AND insert a post-message order for Aman
    // (windowed 14-day return attribution without coupon)
    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/coupons/redeem`)
      .set('Authorization', `Bearer ${token}`)
      .send({ code: 'BDAYCAKE', phoneNumber: '9876543210', orderAmount: 650 })
      .expect(201);

    await withSystemContext(async (client) => {
      const amanRes = await client.query<{ id: string }>(
        "SELECT id FROM public.customers WHERE restaurant_id = $1 AND phone_e164 = '+919811122233'",
        [restaurantId],
      );
      await client.query(
        `
        INSERT INTO public.orders (restaurant_id, customer_id, external_order_id, order_date, order_amount)
        VALUES ($1, $2, 'RETURN-AMAN-1', now() + interval '1 hour', 420)
        `,
        [restaurantId, amanRes.rows[0]!.id],
      );
    });

    // Recompute customer metrics so Aman is now counted as repeat (2 orders)
    await request(app)
      .post(`/api/v1/restaurants/${restaurantId}/customers/recompute-intelligence`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const analyticsRes = await request(app)
      .get(`/api/v1/restaurants/${restaurantId}/analytics`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(analyticsRes.body.messagingFunnel.sent).toBe(2);
    expect(analyticsRes.body.attribution.directCoupon.totalRedemptions).toBe(1);
    expect(analyticsRes.body.attribution.directCoupon.attributedRevenue).toBe(650);
    expect(analyticsRes.body.attribution.windowedReturn14d.ordersCount).toBe(1);
    expect(analyticsRes.body.attribution.windowedReturn14d.estimatedRevenue).toBe(420);
    expect(analyticsRes.body.retention.transactionCustomers).toBe(3);
    expect(analyticsRes.body.retention.repeatCustomers).toBe(2);
    expect(analyticsRes.body.monthlyTrends.length).toBeGreaterThanOrEqual(1);
  });
});
