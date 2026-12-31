import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './config/env.js';
import { AppError, errorMiddleware } from './lib/errors.js';
import { adminRouter } from './routes/admin.js';
import { analyticsRouter } from './routes/analytics.js';
import { authRouter } from './routes/auth.js';
import { automationsRouter } from './routes/automations.js';
import { campaignsRouter } from './routes/campaigns.js';
import { couponsRouter } from './routes/coupons.js';
import { cronRouter } from './routes/cron.js';
import { customersRouter } from './routes/customers.js';
import { dashboardRouter } from './routes/dashboard.js';
import { healthRouter } from './routes/health.js';
import { importsRouter } from './routes/imports.js';
import { restaurantsRouter } from './routes/restaurants.js';
import { webhooksRouter } from './routes/webhooks.js';
import { whatsappRouter } from './routes/whatsapp.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  const allowedOrigins = env.CORS_ORIGIN.split(',').map((o) => o.trim());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (
          allowedOrigins.includes(origin) ||
          (env.NODE_ENV === 'development' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin))
        ) {
          callback(null, true);
          return;
        }
        callback(new Error(`CORS origin denied: ${origin}`));
      },
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  if (env.NODE_ENV !== 'test') {
    app.use(
      '/api/v1/auth',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 40,
        standardHeaders: true,
        legacyHeaders: false,
      }),
    );
    app.use(
      '/api/v1',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 600,
        standardHeaders: true,
        legacyHeaders: false,
      }),
    );
  }

  app.use('/health', healthRouter);
  app.use('/api/v1/health', healthRouter);
  app.use('/api/v1/internal/cron', cronRouter);
  app.use('/api/v1/webhooks', webhooksRouter);
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/admin', adminRouter);
  app.use('/api/v1/restaurants', restaurantsRouter);
  app.use('/api/v1/restaurants/:restaurantId/dashboard', dashboardRouter);
  app.use('/api/v1/restaurants/:restaurantId/imports', importsRouter);
  app.use('/api/v1/restaurants/:restaurantId/customers', customersRouter);
  app.use('/api/v1/restaurants/:restaurantId/whatsapp', whatsappRouter);
  app.use('/api/v1/restaurants/:restaurantId/campaigns', campaignsRouter);
  app.use('/api/v1/restaurants/:restaurantId/coupons', couponsRouter);
  app.use('/api/v1/restaurants/:restaurantId/automations', automationsRouter);
  app.use('/api/v1/restaurants/:restaurantId/analytics', analyticsRouter);

  app.use((_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Route not found'));
  });

  app.use(errorMiddleware);
  return app;
}
