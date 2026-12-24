import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { checkoutRoles } from '@ecomsaas/domain';
import { Throttle } from '@nestjs/throttler';
import type {
  CheckoutCancellationRequest,
  CheckoutRecoveryRequest,
  CreateCheckoutSessionRequest,
  CheckoutSessionResponse,
} from '@ecomsaas/contracts';
import {
  CheckoutCancellationSchema,
  CheckoutRecoverySchema,
  CheckoutRequestSchema,
} from '@ecomsaas/validation/schemas';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SupabaseAuthGuard } from '../auth/guards/supabase-auth.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { CheckoutService } from './checkout.service';

@ApiTags('checkout')
@Controller('api/v1')
@UseGuards(SupabaseAuthGuard, RolesGuard)
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Get('stores/:storeId/checkout/:attemptId')
  @Roles(...checkoutRoles)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Find the current buyer’s order after an interrupted checkout' })
  @ApiNotFoundResponse({ description: 'No checkout attempt for this buyer and store' })
  findAttempt(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @CurrentUser() user: AuthUser
  ) {
    return this.checkoutService.findAttempt(storeId, attemptId, user);
  }

  @Post('stores/:storeId/checkout')
  @Header('Cache-Control', 'private, no-store')
  @Roles(...checkoutRoles)
  @Throttle({ strict: { ttl: 60_000, limit: 5 } })
  @ApiOperation({ summary: 'Create a checkout session' })
  @ApiCreatedResponse({ description: 'Checkout session created' })
  @ApiBadRequestResponse({ description: 'Validation failed' })
  @ApiNotFoundResponse({ description: 'Store or product not found' })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  async createCheckoutSession(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body(new ZodValidationPipe(CheckoutRequestSchema)) body: CreateCheckoutSessionRequest,
    @CurrentUser() user: AuthUser
  ): Promise<CheckoutSessionResponse> {
    return this.checkoutService.createCheckoutSession(body, storeId, user);
  }

  @Post('stores/:storeId/checkout/:orderId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Roles(...checkoutRoles)
  @Throttle({ strict: { ttl: 60_000, limit: 5 } })
  @ApiOperation({ summary: 'Cancel one unpaid checkout owned by the signed-in buyer' })
  cancel(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(CheckoutCancellationSchema)) body: CheckoutCancellationRequest,
    @CurrentUser() user: AuthUser
  ) {
    return this.checkoutService.cancel(body, storeId, orderId, user);
  }

  @Post('stores/:storeId/checkout/:orderId/recover')
  @Header('Cache-Control', 'private, no-store')
  @Roles(...checkoutRoles)
  @Throttle({ strict: { ttl: 60_000, limit: 10 } })
  @ApiOperation({
    summary: 'Review shipping, reopen an attached payment or claim one explicit submission',
  })
  recover(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(CheckoutRecoverySchema)) body: CheckoutRecoveryRequest,
    @CurrentUser() user: AuthUser
  ) {
    return this.checkoutService.recover(body, storeId, orderId, user);
  }

  @Post('stores/:storeId/checkout/:orderId/resume')
  @Header('Cache-Control', 'private, no-store')
  @Roles(...checkoutRoles)
  @Throttle({ strict: { ttl: 60_000, limit: 5 } })
  @ApiOperation({ summary: 'Resume the original payment for an existing reservation' })
  resumeCheckoutSession(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(CheckoutRequestSchema)) body: CreateCheckoutSessionRequest,
    @CurrentUser() user: AuthUser
  ): Promise<CheckoutSessionResponse> {
    return this.checkoutService.createCheckoutSession(body, storeId, user, orderId);
  }
}
