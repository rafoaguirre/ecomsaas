import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Queue, QueueEvents } from 'bullmq';

const leaseToken = '11111111-1111-4111-8111-111111111111';
const confirmation = {
  customerEmail: 'smoke@example.com',
  customerName: 'Smoke fixture',
  orderRef: 'SMOKE-1',
  totalFormatted: '$1.00',
  items: [{ name: 'Fixture', quantity: 1, priceFormatted: '$1.00' }],
  idempotencyKey: 'smoke-recovery',
};

if (process.argv[2] === 'server') {
  let claims = 0;
  let delivered = 0;
  const database = createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/rest/v1/rpc/backend_ready_20261225') {
      response.end('true');
      return;
    }
    if (url.pathname === '/rest/v1/rpc/find_orders_needing_payment_reconciliation') {
      response.end('[]');
      return;
    }
    if (url.pathname === '/rest/v1/rpc/claim_notification_delivery_v2') {
      claims += 1;
      const result = delivered
        ? { status: 'already_sent' }
        : claims === 1
          ? { status: 'busy', retryAfterSeconds: 10 }
          : { status: 'claimed', leaseToken };
      response.end(JSON.stringify(result));
      return;
    }
    if (url.pathname === '/rest/v1/notification_deliveries' && request.method === 'PATCH') {
      assert.equal(url.searchParams.get('claim_token'), `eq.${leaseToken}`);
      assert.equal(url.searchParams.get('status'), 'eq.pending');
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        assert.equal(JSON.parse(body).status, 'sent');
        delivered += 1;
        response.end(JSON.stringify([{ id: leaseToken }]));
      });
      return;
    }
    if (url.pathname === '/probe/status') {
      response.end(JSON.stringify({ claims, delivered }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => database.listen(54321, '0.0.0.0', resolve));
} else {
  const connection = {
    host: process.env.REDIS_HOST,
    port: 6379,
    password: process.env.REDIS_PASSWORD,
  };
  const queue = new Queue('smoke-automation', { connection });
  const events = new QueueEvents('smoke-automation', { connection });
  const emailQueue = new Queue('smoke-email', { connection });
  const emailEvents = new QueueEvents('smoke-email', { connection });
  try {
    await Promise.all([events.waitUntilReady(), emailEvents.waitUntilReady()]);
    if (process.argv[2] === 'submit') {
      const automation = await queue.add('cron.payment-reconciliation', {
        triggeredAt: new Date().toISOString(),
      });
      await automation.waitUntilFinished(events, 20000);
      const generic = await emailQueue.add('email.send', {
        to: { email: 'smoke@example.com' },
        subject: 'Startup smoke',
        html: '<p>Fixture</p>',
      });
      await generic.waitUntilFinished(emailEvents, 20000);
      const email = await emailQueue.add('email.order-confirmation', confirmation, {
        jobId: 'recovery',
      });
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((await email.getState()) === 'delayed') {
          console.log('Automation and email consumed, busy notification retained in Redis');
          break;
        }
        if (attempt === 99) throw new Error('Busy notification never reached delayed state');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } else if (process.argv[2] === 'verify') {
      const email = await emailQueue.getJob('recovery');
      assert.ok(email);
      await email.waitUntilFinished(emailEvents, 30000);
      const completed = await emailQueue.getJob('recovery');
      assert.equal(completed.attemptsMade, 1, 'A busy lease must not exhaust an attempt');
      const duplicate = await emailQueue.add('email.order-confirmation', confirmation);
      await duplicate.waitUntilFinished(emailEvents, 20000);
      const response = await fetch('http://127.0.0.1:54321/probe/status');
      assert.deepEqual(await response.json(), { claims: 3, delivered: 1 });
      console.log('Restarted worker recovered delayed notification and skipped its duplicate');
    } else {
      throw new Error('Expected server, submit, or verify mode');
    }
  } finally {
    await events.close();
    await queue.close();
    await emailEvents.close();
    await emailQueue.close();
  }
}
