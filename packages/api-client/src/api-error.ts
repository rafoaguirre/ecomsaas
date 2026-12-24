function fieldName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z]\w*(?:\.\w+)*$/.test(value) &&
    value.split('.').every((part) => !['__proto__', 'constructor', 'prototype'].includes(part))
  );
}
export class ApiError extends Error {
  readonly reason?: string;
  readonly field?: string;
  readonly fieldErrors?: Record<string, string>;
  constructor(
    public readonly status: number,
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
    if (!details || typeof details !== 'object') return;
    if ('reason' in details && fieldName(details.reason)) this.reason = details.reason;
    if ('field' in details && fieldName(details.field)) this.field = details.field;
    if (
      'fieldErrors' in details &&
      details.fieldErrors &&
      typeof details.fieldErrors === 'object' &&
      !Array.isArray(details.fieldErrors)
    ) {
      this.fieldErrors = Object.fromEntries(
        Object.entries(details.fieldErrors).filter(
          ([key, value]) => fieldName(key) && typeof value === 'string' && value.trim()
        )
      );
    }
  }
}
