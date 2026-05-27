import pino from 'pino';
import { config } from './config';

/**
 * Structured logger — emits JSON in production, pretty-printed in dev.
 *
 * Mandatory fields in every log entry:
 *   timestamp, level, service, version, traceId, spanId, correlationId,
 *   requestId, action, duration_ms (when applicable), orderId (when in context)
 *
 * Per-request fields are added via child loggers: logger.child({ correlationId, requestId })
 */
export const logger = pino({
  level: config.log.level,
  base: {
    service: 'casecellshop-api',
    version: process.env.npm_package_version ?? '1.0.0',
    env: config.env,
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  transport:
    config.env !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
      : undefined,
});
