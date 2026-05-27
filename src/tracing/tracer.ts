/**
 * Distributed tracing — stub with OpenTelemetry-compatible interface.
 *
 * In production, replace this stub with a real OpenTelemetry SDK setup:
 *   npm install @opentelemetry/sdk-node @opentelemetry/auto-instrumentations-node
 *   and configure an OTLP exporter pointing to Datadog Agent or Jaeger.
 *
 * The stub preserves the same API surface so the switch is a drop-in replacement
 * with zero changes in the application code.
 */

import { logger } from '../logger';

export interface Span {
  setAttribute(key: string, value: string | number | boolean): void;
  setStatus(status: 'ok' | 'error', message?: string): void;
  end(): void;
}

export interface Tracer {
  startSpan(name: string, parentSpan?: Span): Span;
}

class StubSpan implements Span {
  private name: string;
  private startTime: number;
  private attributes: Record<string, string | number | boolean> = {};
  private parentSpan?: Span;

  constructor(name: string, parentSpan?: Span) {
    this.name = name;
    this.startTime = Date.now();
    this.parentSpan = parentSpan;
  }

  setAttribute(key: string, value: string | number | boolean): void {
    this.attributes[key] = value;
  }

  setStatus(status: 'ok' | 'error', message?: string): void {
    this.attributes['otel.status'] = status;
    if (message) this.attributes['otel.status_message'] = message;
  }

  end(): void {
    const durationMs = Date.now() - this.startTime;
    // In production this would be exported to a trace backend (Datadog/Jaeger/Zipkin).
    // Here we log as a structured event so traces are visible in logs.
    logger.debug(
      { span: this.name, duration_ms: durationMs, attributes: this.attributes },
      '[TRACE] span completed'
    );
  }
}

class StubTracer implements Tracer {
  startSpan(name: string, parentSpan?: Span): Span {
    return new StubSpan(name, parentSpan);
  }
}

export const tracer: Tracer = new StubTracer();

/**
 * Convenience wrapper — runs fn inside a span and handles start/end/error automatically.
 */
export async function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  parentSpan?: Span
): Promise<T> {
  const span = tracer.startSpan(name, parentSpan);
  try {
    const result = await fn(span);
    span.setStatus('ok');
    return result;
  } catch (err) {
    span.setStatus('error', err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    span.end();
  }
}
