/** Terminal processing failure. A different worker bundle may own the queue. */
export class PermanentJobError extends Error {
  override readonly name = 'PermanentJobError';
}
