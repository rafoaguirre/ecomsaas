import { Injectable, type NestMiddleware } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { traceCommerce } from '@ecomsaas/infrastructure/tracing';

const requests = new AsyncLocalStorage<string>();
export function requestId() {
  return requests.getStore();
}

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    // Never use a caller-controlled header as the correlation key.
    const id = randomUUID();
    const start = Date.now();
    res.setHeader('X-Request-Id', id);
    const report = () => {
      res.off('close', report);
      res.off('finish', report);
      const status = res.statusCode;
      // Successful background probes and catalog traffic need no per-request log.
      if (
        res.writableFinished &&
        status < 400 &&
        !/\/(checkout|webhooks|internal\/jobs)(\/|$)/.test(req.path)
      )
        return;
      traceCommerce(
        'http',
        !res.writableFinished
          ? 'aborted'
          : status >= 500
            ? 'error'
            : status >= 400
              ? 'rejected'
              : 'ok',
        {
          requestId: id,
          durationMs: Date.now() - start,
          status: res.writableFinished ? status : undefined,
        }
      );
    };
    res.once('finish', report);
    res.once('close', report);
    requests.run(id, next);
  }
}
