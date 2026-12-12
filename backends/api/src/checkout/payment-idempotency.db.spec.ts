import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Payment } from '@ecomsaas/domain';
import { PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import { createSupabaseClient, type SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SupabasePaymentRepository } from './supabase-payment.repository';
import { SupabaseWebhookEventLog } from './supabase-webhook-event-log';

const runDbTests = process.env['SUPABASE_DB_INTEGRATION'] === 'true';
const describeDb = runDbTests ? describe : describe.skip;

describeDb('checkout persistence idempotency (db)', () => {
  let supabase: SupabaseClient;
  let paymentRepository: SupabasePaymentRepository;
  let webhookEventLog: SupabaseWebhookEventLog;
  const createdUserIds: string[] = [];
  const createdWebhookEventIds: string[] = [];

  beforeAll(() => {
    supabase = createSupabaseClient({
      url: getRequiredEnv('SUPABASE_URL'),
      key: getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    });
    paymentRepository = new SupabasePaymentRepository(supabase);
    webhookEventLog = new SupabaseWebhookEventLog(supabase);
  });

  afterAll(async () => {
    for (const eventId of createdWebhookEventIds) {
      await supabase.from('webhook_events').delete().eq('provider_event_id', eventId);
    }

    for (const userId of createdUserIds) {
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error) {
        throw new Error(`Failed to delete test user ${userId}: ${error.message}`);
      }
    }
  });

  it('stores only one payment row for a repeated provider event id', async () => {
    const vendorUserId = await createUser('Vendor', {
      full_name: 'DB Vendor',
      business_name: 'DB Vendor Store',
    });
    const customerUserId = await createUser('Customer', {
      full_name: 'DB Customer',
    });
    const vendorProfileId = await getVendorProfileId(vendorUserId);
    const customerProfileId = await getProfileId(customerUserId);
    const storeId = await createStore(vendorProfileId);
    const orderId = await createOrder(storeId, customerProfileId);
    const providerEventId = `evt_${randomUUID()}`;

    const firstPayment = buildPayment({
      id: randomUUID(),
      orderId,
      storeId,
      providerEventId,
    });
    const duplicatePayment = buildPayment({
      id: randomUUID(),
      orderId,
      storeId,
      providerEventId,
    });

    const firstResult = await paymentRepository.record(firstPayment);
    const duplicateResult = await paymentRepository.record(duplicatePayment);

    expect(firstResult.isOk()).toBe(true);
    expect(duplicateResult.isOk()).toBe(true);

    const { data, error } = await supabase
      .from('payments')
      .select('id, provider_event_id')
      .eq('provider', 'stripe')
      .eq('provider_event_id', providerEventId);

    if (error) {
      throw new Error(`Failed to verify payment rows: ${error.message}`);
    }

    expect(data).toHaveLength(1);
    expect(data?.[0]?.id).toBe(firstPayment.id);
  });

  it('treats duplicate webhook event inserts as idempotent success', async () => {
    const providerEventId = `evt_${randomUUID()}`;
    createdWebhookEventIds.push(providerEventId);

    await expect(
      webhookEventLog.record('stripe', providerEventId, 'payment_intent.succeeded')
    ).resolves.toBeUndefined();
    await expect(
      webhookEventLog.record('stripe', providerEventId, 'payment_intent.succeeded')
    ).resolves.toBeUndefined();

    await expect(webhookEventLog.isDuplicate('stripe', providerEventId)).resolves.toBe(true);

    const { data, error } = await supabase
      .from('webhook_events')
      .select('id')
      .eq('provider', 'stripe')
      .eq('provider_event_id', providerEventId);

    if (error) {
      throw new Error(`Failed to verify webhook rows: ${error.message}`);
    }

    expect(data).toHaveLength(1);
  });

  async function createUser(
    role: 'Vendor' | 'Customer',
    metadata: Record<string, string>
  ): Promise<string> {
    const email = `${role.toLowerCase()}-${randomUUID()}@example.com`;
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password: 'TestPassword123!',
      email_confirm: true,
      user_metadata: {
        role,
        ...metadata,
      },
    });

    if (error || !data.user) {
      throw new Error(`Failed to create ${role} user: ${error?.message ?? 'unknown error'}`);
    }

    createdUserIds.push(data.user.id);
    return data.user.id;
  }

  async function getProfileId(userId: string): Promise<string> {
    const { data, error } = await supabase.from('profiles').select('id').eq('id', userId).single();

    if (error || !data) {
      throw new Error(`Failed to load profile ${userId}: ${error?.message ?? 'not found'}`);
    }

    return data.id;
  }

  async function getVendorProfileId(userId: string): Promise<string> {
    const { data, error } = await supabase
      .from('vendor_profiles')
      .select('id')
      .eq('user_id', userId)
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to load vendor profile for ${userId}: ${error?.message ?? 'not found'}`
      );
    }

    return data.id;
  }

  async function createStore(vendorProfileId: string): Promise<string> {
    const { data, error } = await supabase
      .from('stores')
      .insert({
        vendor_profile_id: vendorProfileId,
        name: `DB Test Store ${randomUUID()}`,
        slug: `db-test-store-${randomUUID()}`,
        store_type: 'GENERAL',
        address: {
          street: '123 Main St',
          city: 'Halifax',
          province: 'NS',
          country: 'CA',
          postalCode: 'B3H1A1',
        },
        metadata: {},
      })
      .select('id')
      .single();

    if (error || !data) {
      throw new Error(`Failed to create store: ${error?.message ?? 'unknown error'}`);
    }

    return data.id;
  }

  async function createOrder(storeId: string, userId: string): Promise<string> {
    const referenceId = `ORD-${randomUUID()}`;
    const { data, error } = await supabase
      .from('orders')
      .insert({
        store_id: storeId,
        user_id: userId,
        reference_id: referenceId,
        status: 'PLACED',
        subtotal_amount: 2500,
        subtotal_currency: 'USD',
        total_amount: 2500,
        total_currency: 'USD',
        payment: {
          method: 'STRIPE',
          status: 'PENDING',
        },
        fulfillment: {
          type: 'DELIVERY',
        },
        notes: [],
        metadata: {},
      })
      .select('id')
      .single();

    if (error || !data) {
      throw new Error(`Failed to create order: ${error?.message ?? 'unknown error'}`);
    }

    return data.id;
  }
});

function buildPayment(input: {
  id: string;
  orderId: string;
  storeId: string;
  providerEventId: string;
}): Payment {
  return {
    id: input.id,
    orderId: input.orderId,
    storeId: input.storeId,
    provider: 'stripe',
    providerPaymentId: `pi_${randomUUID()}`,
    providerEventId: input.providerEventId,
    method: PaymentMethod.Stripe,
    status: PaymentStatus.Paid,
    amount: {
      amount: BigInt(2500),
      currency: 'USD',
    },
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function getRequiredEnv(name: 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set when SUPABASE_DB_INTEGRATION=true`);
  }
  return value;
}
