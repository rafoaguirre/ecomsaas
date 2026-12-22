import { NotFoundError } from '@ecomsaas/domain';
import type {
  CancellationResult,
  CheckoutCancellationGateway,
  CheckoutCancellationStore,
  CheckoutSnapshot,
} from '../../ports';

/** Cancel just the authenticated buyer's original reservation. Never create a payment or order. */
export class CancelCheckout {
  constructor(
    private readonly store: CheckoutCancellationStore,
    private readonly gateway: CheckoutCancellationGateway
  ) {}

  async execute(snapshot: CheckoutSnapshot): Promise<{ kind: CancellationResult }> {
    const inspect = await this.store.cancellationStep(snapshot, 'inspect');
    if (inspect === 'missing') throw new NotFoundError('Order', snapshot.orderId);
    if (inspect !== 'ready' && inspect !== 'recorded') return { kind: inspect };

    // No database lock spans a provider call. A claim fences new approvals and
    // survives lost responses. A subsequent request reads the same intent again.
    const state = await this.gateway.inspectCancellation(snapshot);
    if (state !== 'unpaid' && state !== 'cancelled') return { kind: state };
    if (inspect === 'recorded' && state !== 'cancelled') return { kind: 'review' };
    const claim = await this.store.cancellationStep(snapshot, 'claim');
    if (claim !== 'ready' && claim !== 'recorded')
      return { kind: claim === 'missing' ? 'review' : claim };
    if (state === 'unpaid') {
      if (claim === 'recorded') return { kind: 'review' };
      const outcome = await this.gateway.cancelUnpaidIntent(snapshot);
      if (outcome !== 'cancelled') return { kind: outcome };
    }
    const finish = await this.store.cancellationStep(snapshot, 'finish');
    return {
      kind: finish === 'ready' || finish === 'recorded' || finish === 'missing' ? 'review' : finish,
    };
  }
}
