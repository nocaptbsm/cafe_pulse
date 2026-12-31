import {
  confirmImportSchema,
  DATASET_TYPES,
  importColumnMappingSchema,
  retentionCleanupSchema,
  saveMappingProfileSchema,
  type RestaurantRole,
} from '@cafepulse/shared';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { withRlsContext } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import {
  assertTenantRole,
  parseTenantRestaurantId,
  requireRestaurantMember,
} from '../middleware/tenant.js';
import {
  commitImportBatch,
  inspectSpreadsheet,
  stageImportPreview,
  type DateFormatPreference,
} from '../services/importEngine.js';
import {
  buildSampleWorkbookBuffer,
  type SampleWorkbookKind,
} from '../services/sampleWorkbooks.js';

export const importsRouter = Router({ mergeParams: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per POS export
  },
});

const batchIdSchema = z.string().uuid();
const profileIdSchema = z.string().uuid();

function csvEscape(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

importsRouter.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        batches: Array<{
          id: string;
          fileName: string;
          datasetType: string;
          status: string;
          consentAttested: boolean;
          consentSource: string | null;
          totalRows: number;
          validRows: number;
          warningRows: number;
          errorRows: number;
          importedCustomersCount: number;
          importedOrdersCount: number;
          summary: unknown;
          createdAt: string;
          completedAt: string | null;
        }>;
      }>(
        `
        SELECT
          (
            SELECT role
            FROM public.restaurant_members
            WHERE restaurant_id = $1 AND user_id = $2
            LIMIT 1
          ) AS member_role,
          coalesce(
            (
              SELECT json_agg(
                json_build_object(
                  'id', sub.id,
                  'fileName', sub.file_name,
                  'datasetType', sub.dataset_type,
                  'status', sub.status,
                  'consentAttested', sub.consent_attested,
                  'consentSource', sub.consent_source,
                  'totalRows', sub.total_rows,
                  'validRows', sub.valid_rows,
                  'warningRows', sub.warning_rows,
                  'errorRows', sub.error_rows,
                  'importedCustomersCount', sub.imported_customers_count,
                  'importedOrdersCount', sub.imported_orders_count,
                  'summary', sub.summary,
                  'createdAt', sub.created_at,
                  'completedAt', sub.completed_at
                )
                ORDER BY sub.created_at DESC
              )
              FROM (
                SELECT
                  id,
                  file_name,
                  dataset_type,
                  status,
                  consent_attested,
                  consent_source,
                  total_rows,
                  valid_rows,
                  warning_rows,
                  error_rows,
                  imported_customers_count,
                  imported_orders_count,
                  summary,
                  created_at,
                  completed_at
                FROM public.import_batches
                WHERE restaurant_id = $1
                ORDER BY created_at DESC
                LIMIT 30
              ) sub
            ),
            '[]'::json
          ) AS batches
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);
      return { batches: row?.batches ?? [] };
    });

    res.json(payload);
  }),
);

importsRouter.get(
  '/sample.xlsx',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const kind: SampleWorkbookKind = req.query.kind === 'basic' ? 'basic' : 'transactions';
    const buffer = await buildSampleWorkbookBuffer(kind);
    const filename =
      kind === 'basic'
        ? 'cafepulse_basic_customers_sample.xlsx'
        : 'cafepulse_pos_transactions_sample.xlsx';

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

importsRouter.get(
  '/profiles',
  requireAuth,
  asyncHandler(async (req, res) => {
    const restaurantId = parseTenantRestaurantId(req);
    const userId = req.authUser!.id;

    const payload = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        member_role: RestaurantRole | null;
        profiles: Array<{
          id: string;
          name: string;
          datasetType: string;
          columnMappings: Record<string, string>;
          dateFormat: string;
          createdAt: string;
        }>;
      }>(
        `
        SELECT
          (
            SELECT role
            FROM public.restaurant_members
            WHERE restaurant_id = $1 AND user_id = $2
            LIMIT 1
          ) AS member_role,
          coalesce(
            (
              SELECT json_agg(
                json_build_object(
                  'id', p.id,
                  'name', p.name,
                  'datasetType', p.dataset_type,
                  'columnMappings', p.column_mappings,
                  'dateFormat', coalesce(p.date_format, 'auto'),
                  'createdAt', p.created_at
                )
                ORDER BY p.name ASC
              )
              FROM public.import_mapping_profiles p
              WHERE p.restaurant_id = $1
            ),
            '[]'::json
          ) AS profiles
        `,
        [restaurantId, userId],
      );

      const row = result.rows[0];
      assertTenantRole(row?.member_role);
      return { profiles: row?.profiles ?? [] };
    });

    res.json(payload);
  }),
);

importsRouter.post(
  '/profiles',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const input = saveMappingProfileSchema.parse(req.body);

    const profile = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        dataset_type: string;
        column_mappings: Record<string, string>;
        date_format: string | null;
        created_at: string;
      }>(
        `
        INSERT INTO public.import_mapping_profiles (
          restaurant_id,
          name,
          dataset_type,
          column_mappings,
          date_format,
          created_by
        )
        VALUES ($1, $2, $3, $4::jsonb, $5, $6)
        ON CONFLICT (restaurant_id, name) DO UPDATE SET
          dataset_type = EXCLUDED.dataset_type,
          column_mappings = EXCLUDED.column_mappings,
          date_format = EXCLUDED.date_format
        RETURNING id, name, dataset_type, column_mappings, date_format, created_at
        `,
        [
          restaurantId,
          input.name,
          input.datasetType,
          JSON.stringify(input.columnMappings),
          input.dateFormat,
          userId,
        ],
      );
      return result.rows[0]!;
    });

    res.status(201).json({
      profile: {
        id: profile.id,
        name: profile.name,
        datasetType: profile.dataset_type,
        columnMappings: profile.column_mappings,
        dateFormat: profile.date_format ?? 'auto',
        createdAt: profile.created_at,
      },
    });
  }),
);

importsRouter.delete(
  '/profiles/:profileId',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedId = profileIdSchema.safeParse(req.params.profileId);
    if (!parsedId.success) {
      throw new AppError(400, 'INVALID_PROFILE_ID', 'Invalid profileId UUID');
    }

    await withRlsContext(userId, async (client) => {
      await client.query(
        'DELETE FROM public.import_mapping_profiles WHERE id = $1 AND restaurant_id = $2',
        [parsedId.data, restaurantId],
      );
    });

    res.status(204).send();
  }),
);

importsRouter.post(
  '/inspect',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError(400, 'FILE_REQUIRED', 'Please attach a CSV or XLSX file');
    }
    const inspection = await inspectSpreadsheet(req.file.buffer, req.file.originalname);
    res.json(inspection);
  }),
);

const previewMetaSchema = z.object({
  datasetType: z.enum(DATASET_TYPES),
  columnMapping: importColumnMappingSchema,
  dateFormat: z.enum(['auto', 'DMY', 'MDY', 'YMD']).default('auto'),
  mappingProfileId: z.string().uuid().optional().nullable(),
});

importsRouter.post(
  '/preview',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError(400, 'FILE_REQUIRED', 'Please attach a CSV or XLSX file');
    }

    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;

    let rawMapping: unknown = req.body.columnMapping;
    if (typeof rawMapping === 'string') {
      try {
        rawMapping = JSON.parse(rawMapping);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'columnMapping must be valid JSON');
      }
    }

    const parsedMeta = previewMetaSchema.parse({
      datasetType: req.body.datasetType,
      columnMapping: rawMapping,
      dateFormat: req.body.dateFormat ?? 'auto',
      mappingProfileId: req.body.mappingProfileId || null,
    });

    const preview = await withRlsContext(userId, async (client) => {
      return stageImportPreview(client, {
        restaurantId,
        userId,
        fileName: req.file!.originalname,
        fileSizeBytes: req.file!.size,
        buffer: req.file!.buffer,
        datasetType: parsedMeta.datasetType,
        columnMapping: parsedMeta.columnMapping,
        dateFormat: parsedMeta.dateFormat as DateFormatPreference,
        mappingProfileId: parsedMeta.mappingProfileId,
      });
    });

    res.status(201).json(preview);
  }),
);

importsRouter.post(
  '/:batchId/confirm',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedBatchId = batchIdSchema.safeParse(req.params.batchId);
    if (!parsedBatchId.success) {
      throw new AppError(400, 'INVALID_BATCH_ID', 'Invalid batchId UUID');
    }

    const input = confirmImportSchema.parse(req.body);

    const result = await withRlsContext(userId, async (client) => {
      return commitImportBatch(client, {
        restaurantId,
        userId,
        batchId: parsedBatchId.data,
        consentPosture: input.consentPosture,
        consentSource: input.consentSource,
        saveMappingProfileName: input.saveMappingProfileName,
      });
    });

    res.json(result);
  }),
);

importsRouter.get(
  '/:batchId',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedBatchId = batchIdSchema.safeParse(req.params.batchId);
    if (!parsedBatchId.success) {
      throw new AppError(400, 'INVALID_BATCH_ID', 'Invalid batchId UUID');
    }

    const data = await withRlsContext(userId, async (client) => {
      const batchRes = await client.query<{
        id: string;
        file_name: string;
        dataset_type: string;
        status: string;
        total_rows: number;
        valid_rows: number;
        warning_rows: number;
        error_rows: number;
        imported_customers_count: number;
        imported_orders_count: number;
        summary: unknown;
        created_at: string;
        completed_at: string | null;
      }>(
        `
        SELECT
          id,
          file_name,
          dataset_type,
          status,
          total_rows,
          valid_rows,
          warning_rows,
          error_rows,
          imported_customers_count,
          imported_orders_count,
          summary,
          created_at,
          completed_at
        FROM public.import_batches
        WHERE id = $1 AND restaurant_id = $2
        LIMIT 1
        `,
        [parsedBatchId.data, restaurantId],
      );

      const batch = batchRes.rows[0];
      if (!batch) {
        throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Import batch not found');
      }

      const rowsRes = await client.query<{
        row_number: number;
        status: string;
        raw_data: unknown;
        normalized_data: unknown;
        error_messages: string[];
      }>(
        `
        SELECT row_number, status, raw_data, normalized_data, error_messages
        FROM public.import_rows
        WHERE import_batch_id = $1 AND restaurant_id = $2
        ORDER BY
          CASE status WHEN 'error' THEN 0 WHEN 'skipped_duplicate' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
          row_number ASC
        LIMIT 100
        `,
        [parsedBatchId.data, restaurantId],
      );

      return { batch, rows: rowsRes.rows };
    });

    res.json({
      batch: {
        id: data.batch.id,
        fileName: data.batch.file_name,
        datasetType: data.batch.dataset_type,
        status: data.batch.status,
        totalRows: data.batch.total_rows,
        validRows: data.batch.valid_rows,
        warningRows: data.batch.warning_rows,
        errorRows: data.batch.error_rows,
        importedCustomersCount: data.batch.imported_customers_count,
        importedOrdersCount: data.batch.imported_orders_count,
        summary: data.batch.summary,
        createdAt: data.batch.created_at,
        completedAt: data.batch.completed_at,
      },
      rows: data.rows.map((r) => ({
        rowNumber: r.row_number,
        status: r.status,
        rawData: r.raw_data,
        normalizedData: r.normalized_data,
        errorMessages: r.error_messages,
      })),
    });
  }),
);

importsRouter.post(
  '/cleanup-retention',
  requireAuth,
  requireRestaurantMember(['owner', 'manager']),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const { retentionDays } = retentionCleanupSchema.parse(req.body ?? {});

    const scrubbedRows = await withRlsContext(userId, async (client) => {
      const updateRes = await client.query(
        `
        UPDATE public.import_rows ir
        SET
          raw_data = jsonb_build_object('purgedByRetentionPolicy', true),
          normalized_data = NULL
        FROM public.import_batches ib
        WHERE ir.import_batch_id = ib.id
          AND ir.restaurant_id = $1
          AND ib.restaurant_id = $1
          AND ib.status = 'completed'
          AND ib.created_at <= now() - ($2 * interval '1 day')
          AND NOT (ir.raw_data ? 'purgedByRetentionPolicy')
        `,
        [restaurantId, retentionDays],
      );
      return updateRes.rowCount ?? 0;
    });

    res.json({ retentionDays, purgedRowCount: scrubbedRows });
  }),
);

importsRouter.get(
  '/:batchId/errors.csv',
  requireAuth,
  requireRestaurantMember(),
  asyncHandler(async (req, res) => {
    const { restaurantId } = req.tenant!;
    const userId = req.authUser!.id;
    const parsedBatchId = batchIdSchema.safeParse(req.params.batchId);
    if (!parsedBatchId.success) {
      throw new AppError(400, 'INVALID_BATCH_ID', 'Invalid batchId UUID');
    }

    const rows = await withRlsContext(userId, async (client) => {
      const result = await client.query<{
        row_number: number;
        status: string;
        error_messages: string[];
        raw_data: Record<string, unknown>;
      }>(
        `
        SELECT row_number, status, error_messages, raw_data
        FROM public.import_rows
        WHERE import_batch_id = $1
          AND restaurant_id = $2
          AND status IN ('error', 'warning', 'skipped_duplicate')
        ORDER BY row_number ASC
        `,
        [parsedBatchId.data, restaurantId],
      );
      return result.rows;
    });

    const headerKeys = new Set<string>();
    for (const r of rows) {
      for (const k of Object.keys(r.raw_data ?? {})) {
        headerKeys.add(k);
      }
    }
    const dynamicHeaders = Array.from(headerKeys);
    const csvLines: string[] = [
      ['row_number', 'status', 'issues', ...dynamicHeaders].map(csvEscape).join(','),
    ];

    for (const r of rows) {
      csvLines.push(
        [
          r.row_number,
          r.status,
          r.error_messages.join(' | '),
          ...dynamicHeaders.map((h) => r.raw_data?.[h] ?? ''),
        ]
          .map(csvEscape)
          .join(','),
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="import-issues-${parsedBatchId.data.slice(0, 8)}.csv"`,
    );
    res.send(csvLines.join('\n'));
  }),
);
