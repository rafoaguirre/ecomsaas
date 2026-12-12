import Stripe from 'stripe';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  PaymentGateway,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  PaymentEvent,
} from '@ecomsaas/application/ports';
import type { CurrencyCode } from '@ecomsaas/domain';
import type { AppConfig } from '../config';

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
export class StripePaymentGateway implements PaymentGateway {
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

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult> {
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
    if (
      paymentIntent.metadata.orderId !== input.orderId ||
      BigInt(paymentIntent.amount) !== input.amount.amount ||
      paymentIntent.currency.toUpperCase() !== input.currency ||
      ['canceled', 'processing', 'succeeded'].includes(paymentIntent.status)
    )
      throw new Error('Check the payment outcome before retrying');
    if (!paymentIntent.client_secret) {
      throw new Error('Stripe did not return a client secret');
    }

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
    const webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true });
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
