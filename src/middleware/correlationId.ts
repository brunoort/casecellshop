import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';

declare global {
  namespace Express {
    interface Request {
      correlationId: string;
      requestId: string;
    }
  }
}

/**
 * Injects correlationId and requestId into every request.
 *
 * - correlationId: read from X-Correlation-Id header if present (propagated by gateway),
 *   otherwise generated. Must be forwarded in all outbound calls.
 * - requestId: always generated fresh — unique per HTTP request.
 *
 * Both are propagated to the response headers for client-side correlation.
 */
export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId = (req.headers['x-correlation-id'] as string) ?? uuidv4();
  const requestId = uuidv4();

  req.correlationId = correlationId;
  req.requestId = requestId;

  res.setHeader('X-Correlation-Id', correlationId);
  res.setHeader('X-Request-Id', requestId);

  next();
}
