import { PortfolioController } from './portfolio/portfolio.controller';
import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { RequestLoggerMiddleware } from './common/middleware/request-logger.middleware';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth';
import { BullBoardModule } from './bull-board';
import { CheckoutModule } from './checkout';
import { EmailModule } from './email';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { RateLimitStorage } from './common/rate-limit-storage';
import { DatabaseModule } from './database';
import { HealthModule } from './health/health.module';
import { InternalJobsModule } from './internal-jobs/internal-jobs.module';
import { OnboardingModule } from './onboarding';
import { RedisModule } from './redis';
import { StoresModule } from './stores';
import { ProductsModule } from './products';
import { OrdersModule } from './orders';
import { UsersModule } from './users';
import { VendorsModule } from './vendors';

@Module({
  controllers: [PortfolioController],
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        storage: new RateLimitStorage(),
        throttlers: [
          { name: 'default', ttl: 60_000, limit: 60 },
          { name: 'strict', ttl: 60_000, limit: 10 },
        ],
      }),
    }),
    AuthModule,
    DatabaseModule,
    RedisModule,
    EmailModule,
    HealthModule,
    InternalJobsModule,
    OnboardingModule,
    StoresModule,
    ProductsModule,
    OrdersModule,
    CheckoutModule,
    UsersModule,
    VendorsModule,
    BullBoardModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware).forRoutes('{*path}');
  }
}
