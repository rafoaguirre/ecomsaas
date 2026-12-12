import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  HistoricalJsonNotificationDeliveryStore,
  historicalClientSourceSha256,
} from './fixtures/notification-json-client.previous.mjs';

const migration = (name) =>
  readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');

test('earlier JSON-client images require a v2 patch before rollback onto the repaired schema', async () => {
  assert.equal(
    createHash('sha256').update(HistoricalJsonNotificationDeliveryStore.toString()).digest('hex'),
    historicalClientSourceSha256
  );
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create function public.update_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;`);
    await db.exec(migration('20260608000006_notification_deliveries.sql'));
    await db.exec(
      readFileSync(
        new URL('./fixtures/20261204000002_notification_claim.previous.sql', import.meta.url),
        'utf8'
      )
    );
    await db.exec(`grant usage on schema public to service_role;
      grant all on public.notification_deliveries to service_role;
      set role service_role;`);
    const responses = [];
    // Only translate the Supabase transport. The historical response parser is
    // the exact implementation extracted from the earlier worker image.
    const historical = new HistoricalJsonNotificationDeliveryStore({
      async rpc(name, args) {
        assert.equal(name, 'claim_notification_delivery');
        const data = (
          await db.query(`select public.claim_notification_delivery($1,$2,$3,$4) as result`, [
            args.p_channel,
            args.p_idempotency_key,
            args.p_lease_seconds,
            JSON.stringify(args.p_metadata),
          ])
        ).rows[0].result;
        responses.push(data);
        return { data, error: null };
      },
    });
    const input = (key) => ({ channel: 'email.order-confirmation', idempotencyKey: key });
    const oldClaim = await historical.claim(input('before-upgrade'));
    assert.equal(oldClaim.status, 'claimed');
    await db.query(`update public.notification_deliveries set status='sent' where claim_token=$1`, [
      oldClaim.leaseToken,
    ]);
    await db.exec('reset role');
    await db.exec(migration('20261204000003_notification_claim_compatibility.sql'));
    await db.exec('set role service_role');

    await assert.rejects(
      historical.claim(input('after-upgrade')),
      /Invalid notification claim result/
    );
    assert.equal(responses[1], true);
    await assert.rejects(
      historical.claim(input('after-upgrade')),
      /Invalid notification claim result/
    );
    assert.equal(responses[2], false);
    const claimV2 = async (key) =>
      (
        await db.query(
          `select public.claim_notification_delivery_v2('email.order-confirmation',$1,300,'{}') as result`,
          [key]
        )
      ).rows[0].result;
    const busy = await claimV2('after-upgrade');
    assert.equal(busy.status, 'busy');
    assert.ok(busy.retryAfterSeconds > 0 && busy.retryAfterSeconds <= 300);

    // Draining old processes does not release this orphaned claim. A supported
    // v2 consumer can recover it once its lease expires, without a schema flip.
    await db.exec(`update public.notification_deliveries set claimed_at=now()-interval '301 seconds'
      where idempotency_key='after-upgrade'`);
    const reclaimed = await claimV2('after-upgrade');
    assert.equal(reclaimed.status, 'claimed');
    await db.query(`update public.notification_deliveries set status='sent' where claim_token=$1`, [
      reclaimed.leaseToken,
    ]);
    assert.equal((await claimV2('after-upgrade')).status, 'already_sent');
    const legacySent = (
      await db.query(
        `select public.claim_notification_delivery('email.order-confirmation','after-upgrade') as result`
      )
    ).rows[0].result;
    assert.equal(legacySent, false);
    const legacyNew = (
      await db.query(
        `select public.claim_notification_delivery('email.order-confirmation','boolean-client-new') as result`
      )
    ).rows[0].result;
    assert.equal(legacyNew, true);

    // An explicitly selected local historical image can be checked against the
    // same real PostgreSQL responses. CI uses the frozen implementation above.
    if (process.env.LEGACY_JSON_CLIENT_IMAGE) {
      const image = spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '--pull=never',
          '--network',
          'none',
          '-i',
          '--entrypoint',
          'node',
          process.env.LEGACY_JSON_CLIENT_IMAGE,
          '--input-type=module',
          '-e',
          `
          import { createHash } from 'node:crypto';
          import { readFileSync } from 'node:fs';
          import { SupabaseNotificationDeliveryStore } from '@ecomsaas/infrastructure/automation';
          const responses = JSON.parse(readFileSync(0, 'utf8'));
          const outcomes = [];
          for (const data of responses) {
            const store = new SupabaseNotificationDeliveryStore({ rpc: async () => ({ data, error: null }) });
            try { outcomes.push(await store.claim({ channel: 'email', idempotencyKey: 'fixture' })); }
            catch (error) { outcomes.push({ error: error.message }); }
          }
          console.log(JSON.stringify({ hash: createHash('sha256').update(SupabaseNotificationDeliveryStore.toString()).digest('hex'), outcomes }));
        `,
        ],
        { input: JSON.stringify(responses), encoding: 'utf8', timeout: 30000 }
      );
      assert.equal(image.status, 0, image.stderr);
      const actual = JSON.parse(image.stdout.trim());
      assert.equal(actual.hash, historicalClientSourceSha256);
      assert.deepEqual(actual.outcomes, [
        oldClaim,
        { error: 'Invalid notification claim result; apply notification recovery migration' },
        { error: 'Invalid notification claim result; apply notification recovery migration' },
      ]);
    }
  } finally {
    await db.close();
  }
});

test('original boolean clients and v2 clients share leases through upgrade and backend rollback', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create function public.update_updated_at() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;`);
    await db.exec(migration('20260608000006_notification_deliveries.sql'));
    const claim = async (name, key) =>
      (
        await db.query(`select public.${name}('email.order-confirmation',$1,300,'{}') as result`, [
          key,
        ])
      ).rows[0].result;
    assert.equal(await claim('claim_notification_delivery', 'old-active'), true);
    assert.equal(await claim('claim_notification_delivery', 'old-active'), false);
    await claim('claim_notification_delivery', 'old-sent');
    await db.exec(
      `update public.notification_deliveries set status='sent' where idempotency_key='old-sent'`
    );
    await db.exec(migration('20261204000002_notification_claim_recovery.sql'));
    await db.exec(migration('20261204000003_notification_claim_compatibility.sql'));
    assert.equal(await claim('claim_notification_delivery', 'old-sent'), false);
    assert.equal(
      (await claim('claim_notification_delivery_v2', 'old-sent')).status,
      'already_sent'
    );
    assert.equal(await claim('claim_notification_delivery', 'old-active'), false);
    assert.equal((await claim('claim_notification_delivery_v2', 'old-active')).status, 'busy');
    const newer = await claim('claim_notification_delivery_v2', 'new-active');
    assert.equal(newer.status, 'claimed');
    assert.equal(await claim('claim_notification_delivery', 'new-active'), false);
    await db.query(`update public.notification_deliveries set status='sent' where claim_token=$1`, [
      newer.leaseToken,
    ]);
    // An original boolean-contract backend uses Boolean(data).
    assert.equal(Boolean(await claim('claim_notification_delivery', 'new-active')), false);
    assert.equal(await claim('claim_notification_delivery', 'rollback-new-send'), true);
    assert.equal(
      (await claim('claim_notification_delivery_v2', 'rollback-new-send')).status,
      'busy'
    );
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      for (const name of ['claim_notification_delivery', 'claim_notification_delivery_v2']) {
        await assert.rejects(claim(name, 'denied'), (error) => error.code === '42501');
      }
      await db.exec('reset role');
    }
  } finally {
    await db.close();
  }
});

test('forward migration repairs the earlier JSON contract without losing sent rows', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create function public.update_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;`);
    await db.exec(migration('20260608000006_notification_deliveries.sql'));
    await db.exec(migration('20261204000002_notification_claim_recovery.sql'));
    await db.exec(`drop function public.claim_notification_delivery(text,text,integer,jsonb);
      alter function public.claim_notification_delivery_v2(text,text,integer,jsonb) rename to claim_notification_delivery;
      insert into public.notification_deliveries(channel,idempotency_key,status) values ('email','sent','sent');`);
    await db.exec(migration('20261204000003_notification_claim_compatibility.sql'));
    const row = (
      await db.query(`select public.claim_notification_delivery('email','sent') as legacy,
      public.claim_notification_delivery_v2('email','sent')->>'status' as modern`)
    ).rows[0];
    assert.deepEqual(row, { legacy: false, modern: 'already_sent' });
  } finally {
    await db.close();
  }
});
