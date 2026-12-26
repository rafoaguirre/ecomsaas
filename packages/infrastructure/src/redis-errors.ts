// Redis errors can carry credentials in command arguments, plus hostnames
// and payloads. Never pass the event or its message to a log sink.
export function redisErrorReporter(role: 'cache' | 'producer' | 'consumer'): () => void {
  let nextReport = 0;
  return () => {
    const now = Date.now();
    if (now < nextReport) return;
    nextReport = now + 60_000;
    try {
      console.error(`Redis ${role} error. Check service readiness.`);
    } catch {
      // A failing listener can trigger BullMQ's raw error fallback.
    }
  };
}
