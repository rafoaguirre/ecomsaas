/**
 * Receipt returned after dispatching a job.
 */
export interface JobDispatchReceipt {
  jobId: string;
}

/**
 * Application-layer port for dispatching background jobs.
 *
 * Use-cases depend on this interface; the concrete broker (BullMQ, SQS, etc.)
 * is injected at the composition root and lives in the infrastructure layer.
 */
export interface JobDispatcher {
  dispatch<TPayload>(jobName: string, payload: TPayload): Promise<JobDispatchReceipt>;
}
