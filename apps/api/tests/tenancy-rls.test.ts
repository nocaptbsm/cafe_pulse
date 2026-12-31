import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://localhost:5432/cafepulse_test';
process.env.DATABASE_URL = TEST_DB_URL;
process.env.NODE_ENV = 'test';
process.env.AUTH_MODE = 'local';

const { createApp } = await import('../src/app.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { closeSharedPool, getPool, withRlsContext } = await import('../src/db/pool.js');

const app = createApp();

describe('CafePulse Multi-Tenancy, Auth & PostgreSQL RLS Isolation', () => {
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

  async function registerAndOnboard(email: string, fullName: string, cafeName: string) {
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password: 'Password123!', fullName })
      .expect(201);

    const token = regRes.body.accessToken as string;
    const userId = regRes.body.user.id as string;

    const cafeRes = await request(app)
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: cafeName, cafeType: 'specialty_coffee' })
      .expect(201);

    return {
      token,
      userId,
      restaurantId: cafeRes.body.restaurant.id as string,
    };
  }

  it('provisions workspace, presets, and dashboard summary on onboarding', async () => {
    const owner = await registerAndOnboard('aroma@cafe.in', 'Aroma Owner', 'Cafe Aroma');

    const dashRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/dashboard`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(dashRes.body.restaurant.name).toBe('Cafe Aroma');
    expect(dashRes.body.restaurant.currencyCode).toBe('INR');
    expect(dashRes.body.restaurant.analyticsScope).toBe('none');
    expect(dashRes.body.segments).toHaveLength(5);
    expect(dashRes.body.onboardingChecklist).toEqual({
      workspaceCreated: true,
      datasetImported: false,
      transactionsConnected: false,
      whatsappConnected: false,
      firstCampaignSent: false,
    });
  });

  it('blocks cross-tenant API access and enforces PostgreSQL RLS directly at the DB layer', async () => {
    const ownerA = await registerAndOnboard('owner-a@cafe.in', 'Owner A', 'Cafe Aroma');
    const ownerB = await registerAndOnboard('owner-b@cafe.in', 'Owner B', 'Roast House');

    // Insert a customer inside Cafe Aroma using Owner A's RLS context
    await withRlsContext(ownerA.userId, async (client) => {
      await client.query(
        `
        INSERT INTO public.customers (restaurant_id, full_name, phone_e164, consent_status)
        VALUES ($1, 'Rahul Sharma', '+919876543210', 'opted_in')
        `,
        [ownerA.restaurantId],
      );
    });

    // API level: Owner B cannot access Cafe Aroma endpoints
    await request(app)
      .get(`/api/v1/restaurants/${ownerA.restaurantId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .expect(403);

    await request(app)
      .patch(`/api/v1/restaurants/${ownerA.restaurantId}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({ name: 'Hijacked Cafe' })
      .expect(403);

    await request(app)
      .get(`/api/v1/restaurants/${ownerA.restaurantId}/dashboard`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .expect(403);

    // Direct PostgreSQL RLS level: Owner B sees 0 Cafe Aroma rows and cannot insert into Cafe Aroma
    await withRlsContext(ownerB.userId, async (client) => {
      const visibleRestaurants = await client.query<{ id: string }>(
        'SELECT id FROM public.restaurants',
      );
      expect(visibleRestaurants.rows.map((r) => r.id)).toEqual([ownerB.restaurantId]);

      const visibleCustomers = await client.query<{ id: string }>(
        'SELECT id FROM public.customers',
      );
      expect(visibleCustomers.rows).toHaveLength(0);

      await expect(
        client.query(
          `
          INSERT INTO public.customers (restaurant_id, full_name, phone_e164)
          VALUES ($1, 'Intruder Guest', '+919811111111')
          `,
          [ownerA.restaurantId],
        ),
      ).rejects.toThrow();
    });
  });

  it('enforces member roles and prevents removing the last owner', async () => {
    const owner = await registerAndOnboard('owner@cafe.in', 'Cafe Owner', 'Bean Lab');

    await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'staff@cafe.in', password: 'Password123!', fullName: 'Counter Staff' })
      .expect(201);

    const staffLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'staff@cafe.in', password: 'Password123!' })
      .expect(200);
    const staffToken = staffLogin.body.accessToken as string;

    // Owner invites staff member
    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ email: 'staff@cafe.in', role: 'staff' })
      .expect(201);

    // Staff can read dashboard & members, but cannot update cafe settings or add members
    await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/dashboard`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    await request(app)
      .patch(`/api/v1/restaurants/${owner.restaurantId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ name: 'Renamed By Staff' })
      .expect(403);

    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/members`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ email: 'another@cafe.in', role: 'staff' })
      .expect(403);

    // Fetch owner membership ID and verify last-owner protection
    const membersRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/members`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const ownerMembership = (membersRes.body.members as Array<{ id: string; role: string }>).find(
      (m) => m.role === 'owner',
    )!;

    await request(app)
      .delete(`/api/v1/restaurants/${owner.restaurantId}/members/${ownerMembership.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(400);
  });
});
