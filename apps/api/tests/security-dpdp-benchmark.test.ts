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
const { commitImportBatch, stageImportPreview } = await import('../src/services/importEngine.js');

const app = createApp();

describe('Phase 8: Security Hardening, DPDP Compliance, Platform Admin & 15k-Row Benchmark', () => {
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

  async function registerAndCreateCafe(email: string, cafeName: string) {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email, password: 'Password123!', fullName: cafeName })
      .expect(201);
    const token = reg.body.accessToken as string;
    const userId = reg.body.user.id as string;

    const cafe = await request(app)
      .post('/api/v1/restaurants')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: cafeName, cafeType: 'specialty_coffee' })
      .expect(201);

    return { token, userId, restaurantId: cafe.body.restaurant.id as string };
  }

  it('enforces DPDP data export, anonymization, full deletion, and retention cleanup', async () => {
    const owner = await registerAndCreateCafe('dpdp@cafe.in', 'DPDP Cafe');

    const csv = [
      'Name,Phone,Bill_Date,Net_Amount,Bill_No',
      'Karan Malhotra,9876543210,2026-12-20,500,D-1',
      'Sanya Kapoor,9811122233,2026-12-21,600,D-2',
    ].join('\n');

    const prev = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/preview`)
      .set('Authorization', `Bearer ${owner.token}`)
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
      .attach('file', Buffer.from(csv, 'utf8'), 'dpdp.csv')
      .expect(201);

    await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/${prev.body.batch.id}/confirm`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ consentPosture: 'opted_in', consentSource: 'Web signup' })
      .expect(200);

    const custs = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const karan = (custs.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919876543210',
    );
    const sanya = (custs.body.customers as Array<any>).find(
      (c) => c.phoneE164 === '+919811122233',
    );

    // 1. Export portable DPDP JSON bundle
    const exportRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers/${karan.id}/export`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(exportRes.body.framework).toBe('DPDP_PORTABLE_EXPORT');
    expect(exportRes.body.customer.phone_e164).toBe('+919876543210');
    expect(exportRes.body.orders).toHaveLength(1);
    expect(exportRes.body.consentHistory).toHaveLength(1);

    // 2. Anonymize Karan: scrubs PII + import_rows, keeps aggregate order accounting
    await request(app)
      .delete(`/api/v1/restaurants/${owner.restaurantId}/customers/${karan.id}?mode=anonymize`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    const karanDetail = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers/${karan.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    expect(karanDetail.body.customer.fullName).toBe('Erased Guest');
    expect(karanDetail.body.customer.phoneE164).toMatch(/^erased:/);
    expect(karanDetail.body.customer.consentStatus).toBe('opted_out');
    expect(karanDetail.body.orders).toHaveLength(1);

    // 3. Hard delete Sanya: deletes customer & scrubs staged import_rows
    await request(app)
      .delete(`/api/v1/restaurants/${owner.restaurantId}/customers/${sanya.id}?mode=delete`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);

    await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers/${sanya.id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(404);

    // Verify staged import_rows PII was scrubbed for both erased guests
    await withSystemContext(async (client) => {
      const irRes = await client.query<{ raw_data: Record<string, unknown> }>(
        'SELECT raw_data FROM public.import_rows WHERE import_batch_id = $1',
        [prev.body.batch.id],
      );
      expect(irRes.rows.every((r) => r.raw_data.erased === true)).toBe(true);

      // Backdate batch to verify retention cleanup policy
      await client.query(
        "UPDATE public.import_batches SET created_at = now() - interval '120 days' WHERE id = $1",
        [prev.body.batch.id],
      );
    });

    const cleanupRes = await request(app)
      .post(`/api/v1/restaurants/${owner.restaurantId}/imports/cleanup-retention`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ retentionDays: 90 })
      .expect(200);

    expect(cleanupRes.body.purgedRowCount).toBe(2);
  });

  it('enforces Platform Admin RBAC and blocks cross-tenant access across all routes', async () => {
    const ownerA = await registerAndCreateCafe('a@cafe.in', 'Cafe Alpha');
    const ownerB = await registerAndCreateCafe('b@cafe.in', 'Cafe Beta');

    // Regular owners cannot hit Platform Admin APIs
    await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .expect(403);

    await request(app)
      .patch(`/api/v1/admin/restaurants/${ownerA.restaurantId}/subscription`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .send({ subscriptionTier: 'growth' })
      .expect(403);

    // Cross-tenant isolation check across Phase 4-8 routes
    for (const url of [
      `/api/v1/restaurants/${ownerA.restaurantId}/whatsapp`,
      `/api/v1/restaurants/${ownerA.restaurantId}/campaigns`,
      `/api/v1/restaurants/${ownerA.restaurantId}/coupons`,
      `/api/v1/restaurants/${ownerA.restaurantId}/automations`,
      `/api/v1/restaurants/${ownerA.restaurantId}/analytics`,
    ]) {
      await request(app).get(url).set('Authorization', `Bearer ${ownerB.token}`).expect(403);
    }

    // Grant platform admin privilege and verify Admin APIs
    await withSystemContext(async (client) => {
      await client.query('UPDATE public.profiles SET is_platform_admin = true WHERE id = $1', [
        ownerA.userId,
      ]);
    });

    const adminOverview = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${ownerA.token}`)
      .expect(200);

    expect(adminOverview.body.summary.totalRestaurants).toBe(2);

    const subUpdate = await request(app)
      .patch(`/api/v1/admin/restaurants/${ownerB.restaurantId}/subscription`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .send({ subscriptionTier: 'premium' })
      .expect(200);

    expect(subUpdate.body.restaurant.subscriptionTier).toBe('premium');
  });

  it('processes the Cafe Aroma benchmark (3,000 customers / 15,000 transactions) and serves queries under 1s', async () => {
    const owner = await registerAndCreateCafe('aroma-bench@cafe.in', 'Cafe Aroma Benchmark');

    const lines: string[] = ['Bill_No,Customer_Name,Mobile_Number,Bill_Date,Net_Amount'];
    const baseMs = new Date('2026-10-01T10:00:00Z').getTime();

    for (let custIdx = 0; custIdx < 3000; custIdx++) {
      const phone = `90000${String(custIdx).padStart(5, '0')}`;
      const name = `Guest_${custIdx}`;
      for (let txnIdx = 0; txnIdx < 5; txnIdx++) {
        const billNo = `AROMA-${custIdx}-${txnIdx}`;
        const dateStr = new Date(baseMs + txnIdx * 15 * 86_400_000).toISOString().slice(0, 10);
        const amount = 250 + ((custIdx + txnIdx) % 5) * 50;
        lines.push(`${billNo},${name},${phone},${dateStr},${amount}`);
      }
    }

    const csvBuffer = Buffer.from(lines.join('\n'), 'utf8');

    const tStart = performance.now();
    const batchId = await withSystemContext(async (client) => {
      const preview = await stageImportPreview(client, {
        restaurantId: owner.restaurantId,
        userId: owner.userId,
        fileName: 'cafe_aroma_15k.csv',
        fileSizeBytes: csvBuffer.length,
        buffer: csvBuffer,
        datasetType: 'detailed_transactions',
        columnMapping: {
          order_id: 'Bill_No',
          customer_name: 'Customer_Name',
          phone_number: 'Mobile_Number',
          order_date: 'Bill_Date',
          order_amount: 'Net_Amount',
        },
      });
      expect(preview.batch.validRows).toBe(15000);

      const commit = await commitImportBatch(client, {
        restaurantId: owner.restaurantId,
        userId: owner.userId,
        batchId: preview.batch.id,
        consentPosture: 'opted_in',
        consentSource: 'Cafe Aroma CRM consent migration',
      });
      expect(commit.importedCustomersCount).toBe(3000);
      expect(commit.importedOrdersCount).toBe(15000);
      return preview.batch.id;
    });
    const importDurationMs = performance.now() - tStart;
    expect(batchId).toBeTruthy();
    expect(importDurationMs).toBeLessThan(20000);

    const tCust = performance.now();
    const custRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/customers?page=1&pageSize=25`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    const custQueryMs = performance.now() - tCust;

    expect(custRes.body.total).toBe(3000);
    expect(custRes.body.customers).toHaveLength(25);
    expect(custQueryMs).toBeLessThan(1000);

    const tAnalytics = performance.now();
    const analyticsRes = await request(app)
      .get(`/api/v1/restaurants/${owner.restaurantId}/analytics`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    const analyticsQueryMs = performance.now() - tAnalytics;

    expect(analyticsRes.body.retention.transactionCustomers).toBe(3000);
    expect(analyticsRes.body.retention.repeatCustomers).toBe(3000);
    expect(analyticsRes.body.retention.totalOrders).toBe(15000);
    expect(analyticsQueryMs).toBeLessThan(1000);
  }, 30000);
});
