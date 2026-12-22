import { checkSigningFile } from './config/webhook-secret';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { requireBackendSchema, type SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from './database';
import {
  bootstrapEnvWithSecrets,
  loadLocalEnvFiles,
  enforceStripeTestMode,
} from '@ecomsaas/infrastructure/secrets';
import { OPTIONAL_PRELOAD_KEYS, REQUIRED_SECRET_KEYS } from './config';

async function bootstrap() {
  // Load local env files so bootstrap-backed secret resolution sees the same
  // package-level config that NestJS would later use via ConfigModule.
  loadLocalEnvFiles();

  // Resolve bootstrap-backed env values before NestJS reads process.env.
  await bootstrapEnvWithSecrets({
    requiredKeys: (await checkSigningFile(process.env))
      ? REQUIRED_SECRET_KEYS.filter((key) => key !== 'STRIPE_WEBHOOK_SECRET')
      : REQUIRED_SECRET_KEYS,
    optionalKeys: OPTIONAL_PRELOAD_KEYS,
  });
  enforceStripeTestMode(process.env);

  // ConfigModule evaluates while AppModule is imported. Load it only after
  // local overrides and secrets have populated the environment.
  const { AppModule } = await import('./app.module.js');

  const { CORS_ORIGIN, PORT, NODE_ENV } = process.env;

  // 2. Create the NestJS application.
  //    ConfigModule (global) reads the now-populated process.env values.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Preserve raw body for Stripe webhook signature verification
    rawBody: true,
  });

  // Cloud Run considers a listening port ready. Refuse traffic and postpone
  // Nest initialization hooks (including consumers) until the schema matches.
  if (NODE_ENV === 'production' || process.env.K_SERVICE) {
    await requireBackendSchema(app.get<SupabaseClient>(SUPABASE_CLIENT));
  }

  // Body size limit — prevent large payload attacks
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: true });

  // Enable graceful shutdown hooks (SIGTERM / SIGINT)
  app.enableShutdownHooks();

  // Security headers
  app.use(helmet());

  // CORS
  const corsOrigin = CORS_ORIGIN ?? 'http://localhost:3001';

  app.enableCors({
    origin: corsOrigin.split(',').map((o) => o.trim()),
    credentials: true,
  });

  // Swagger / OpenAPI (non-production only)
  if (NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('EcomSaaS API')
      .setDescription('Multi-vendor e-commerce SaaS platform API')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = PORT ?? 3000;
  await app.listen(port);

  const logger = new Logger('Bootstrap');
  logger.log(`API running on http://localhost:${String(port)}`);
  logger.log(`Swagger docs at http://localhost:${String(port)}/api/docs`);
}

void bootstrap();
