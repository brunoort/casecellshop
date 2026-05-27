import { Request, Response, NextFunction } from 'express';
import { logger } from '../logger';
import { httpRequestsTotal, httpRequestDurationMs } from '../metrics';

/**
 * Request/response logger + HTTP metrics.
 *
 * Emits a structured log line per request with:
 *   method, route, status, duration_ms, correlationId, requestId
 *
 * Also increments prometheus counters and histograms.
 */
export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();

  res.on('finish', () => {
    const durationMs = Date.now() - start;
    const route = req.route?.path ?? req.path;

    httpRequestsTotal.inc({
      method: req.method,
      route,
      status_code: String(res.statusCode),
    });

    httpRequestDurationMs.observe({ method: req.method, route }, durationMs);

    const logLevel = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';

    logger[logLevel](
      {
        action: 'http.request',
        method: req.method,
        route,
        status_code: res.statusCode,
        duration_ms: durationMs,
        correlationId: req.correlationId,
        requestId: req.requestId,
      },
      `${req.method} ${route} ${res.statusCode}`
    );
  });

  next();
}
