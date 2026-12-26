import { traceOperation } from '@ecomsaas/infrastructure/tracing';
import { requestId } from '../common/middleware/request-logger.middleware';
import { readTestSigningSecret } from '../config/webhook-secret';
import Stripe from 'stripe';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  PaymentGateway,
  CheckoutCancellationGateway,
  CheckoutSnapshot,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  PaymentEvent,
} from '@ecomsaas/application/ports';
import { isUnfundedStripeIntent } from '@ecomsaas/infrastructure/automation';
import type { CurrencyCode } from '@ecomsaas/domain';
import type { AppConfig } from '../config';

type StripeIntent = Awaited<ReturnType<InstanceType<typeof Stripe>['paymentIntents']['retrieve']>>;

/** Stripe webhook event representation. */
interface WebhookEvent {
  id: string;
  type: string;
  data: {
    object: {
      id: string;
      amount?: number;
      amount_received?: number;
      currency?: string;
      metadata?: Record<string, string>;
      last_payment_error?: { message: string };
    };
  };
}

@Injectable()
export class StripePaymentGateway implements PaymentGateway, CheckoutCancellationGateway {
  readonly provider = 'stripe';

  private _stripe: InstanceType<typeof Stripe> | undefined;

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  private get stripe(): InstanceType<typeof Stripe> {
    if (!this._stripe) {
      const secretKey = this.config.get('STRIPE_SECRET_KEY', { infer: true });
      this._stripe = new Stripe(secretKey);
    }
    return this._stripe;
  }

  private cancellationState(snapshot: CheckoutSnapshot, intent: StripeIntent) {
    if (
      intent.id !== snapshot.paymentIntentId ||
      intent.metadata?.orderId !== snapshot.orderId ||
      !Number.isSafeInteger(intent.amount) ||
      String(intent.amount) !== snapshot.amount ||
      intent.currency.toUpperCase() !== snapshot.currency
    )
      return 'review' as const;
    if (intent.status === 'succeeded') return 'verify' as const;
    if (!isUnfundedStripeIntent(intent)) return 'review' as const;
    return intent.status === 'canceled' ? ('cancelled' as const) : ('unpaid' as const);
  }

  async inspectCancellation(snapshot: CheckoutSnapshot) {
    try {
      const intent = await this.stripe.paymentIntents.retrieve(snapshot.paymentIntentId);
      return this.cancellationState(snapshot, intent);
    } catch {
      return 'review' as const;
    }
  }

  async cancelUnpaidIntent(snapshot: CheckoutSnapshot) {
    try {
      const intent = await this.stripe.paymentIntents.cancel(
        snapshot.paymentIntentId,
        {},
        {
          idempotencyKey: 'buyer-cancel-' + snapshot.orderId + '-' + snapshot.paymentIntentId,
        }
      );
      const outcome = this.cancellationState(snapshot, intent);
      return outcome === 'unpaid' ? ('review' as const) : outcome;
    } catch {
      // The request may have succeeded. Only a verified response permits stock release.
      return 'review' as const;
    }
  }

  async readPaymentIntent(input: CreatePaymentIntentInput & { existingIntentId: string }) {
    if (!input.existingIntentId) return;
    try {
      return await traceOperation(
        'payment.read',
        { requestId: requestId(), order: input.orderId, intent: input.existingIntentId },
        async () =>
          this.payable(input, await this.stripe.paymentIntents.retrieve(input.existingIntentId)),
        (result) => ({ outcome: result ? 'ready' : 'review' })
      );
    } catch {
      // Never expose raw provider exceptions or create a replacement on lookup failure.
      return undefined;
    }
  }

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult> {
    return traceOperation(
      input.existingIntentId ? 'payment.read' : 'payment.create',
      { requestId: requestId(), order: input.orderId, intent: input.existingIntentId },
      () => this.prepareIntent(input),
      (result) => ({ outcome: 'ready', intent: result.paymentIntentId })
    );
  }

  private async prepareIntent(input: CreatePaymentIntentInput) {
    const paymentIntent = input.existingIntentId
      ? await this.stripe.paymentIntents.retrieve(input.existingIntentId)
      : await this.stripe.paymentIntents.create(
          {
            amount: Number(input.amount.amount),
            currency: input.amount.currency.toLowerCase(),
            metadata: {
              ...input.metadata,
              orderId: input.orderId,
            },
            automatic_payment_methods: {
              enabled: true,
            },
          },
          { idempotencyKey: 'checkout-' + input.orderId }
        );
    const result = this.payable(input, paymentIntent);
    if (!result) throw new Error('Check the payment outcome before retrying');
    return result;
  }

  private payable(
    input: CreatePaymentIntentInput,
    paymentIntent: StripeIntent
  ): PaymentIntentResult | undefined {
    if (
      (input.existingIntentId !== undefined && paymentIntent.id !== input.existingIntentId) ||
      paymentIntent.metadata.orderId !== input.orderId ||
      BigInt(paymentIntent.amount) !== input.amount.amount ||
      paymentIntent.currency.toUpperCase() !== input.currency ||
      !['requires_payment_method', 'requires_confirmation'].includes(paymentIntent.status) ||
      paymentIntent.amount_received !== 0 ||
      !paymentIntent.client_secret
    )
      return;

    return {
      paymentIntentId: paymentIntent.id,
      amount: input.amount,
      currency: input.amount.currency as CurrencyCode,
      providerData: { clientSecret: paymentIntent.client_secret },
    };
  }

  async confirmPaymentIntent(paymentIntentId: string): Promise<{ status: string }> {
    const pi = await this.stripe.paymentIntents.retrieve(paymentIntentId);
    return { status: pi.status };
  }

  async cancelPaymentIntent(paymentIntentId: string): Promise<void> {
    await this.stripe.paymentIntents.cancel(paymentIntentId);
  }

  /**
   * Verify a webhook signature and parse the event.
   */
  private constructWebhookEvent(payload: Uint8Array, signature: string): WebhookEvent {
    const file = this.config.get('STRIPE_WEBHOOK_SECRET_FILE', { infer: true });
    const webhookSecret = file
      ? readTestSigningSecret(file)
      : this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true });
    if (!webhookSecret) throw new Error('Missing webhook signing secret');
    const event = this.stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    return event as unknown as WebhookEvent;
  }

  /**
   * Verify signature and map Stripe events to a normalized PaymentEvent.
   */
  parseWebhookEvent(payload: Uint8Array, signature: string): PaymentEvent {
    const event = this.constructWebhookEvent(payload, signature);

    switch (event.type) {
      case 'payment_intent.succeeded': {
        const pi = event.data.object;
        if (
          pi.amount_received === undefined ||
          !Number.isSafeInteger(pi.amount_received) ||
          pi.amount_received < 0 ||
          !pi.currency
        ) {
          throw new Error('Stripe success event is missing a valid received amount or currency');
        }
        return {
          kind: 'PaymentConfirmed',
          provider: this.provider,
          providerEventId: event.id,
          providerPaymentId: pi.id,
          orderId: pi.metadata?.orderId ?? '',
          amount: pi.amount_received,
          currency: pi.currency,
        };
      }

      case 'payment_intent.payment_failed': {
        const pi = event.data.object;
        return {
          kind: 'PaymentFailed',
          provider: this.provider,
          providerEventId: event.id,
          providerPaymentId: pi.id,
          orderId: pi.metadata?.orderId,
          reason: pi.last_payment_error?.message ?? 'unknown',
        };
      }

      default:
        return {
          kind: 'Unknown',
          provider: this.provider,
          providerEventId: event.id,
          rawType: event.type,
        };
    }
  }
}
