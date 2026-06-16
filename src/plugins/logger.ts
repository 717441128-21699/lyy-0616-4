import { Plugin, RequestContext } from '../types';

export interface LoggerPluginConfig {
  logHeaders?: boolean;
  logBody?: boolean;
  excludePaths?: string[];
}

export function createLoggerPlugin(config: LoggerPluginConfig = {}): Plugin<LoggerPluginConfig> {
  return {
    name: 'logger',
    version: '1.0.0',
    description: 'Request and response logging plugin',
    phase: ['request', 'response', 'error'],
    priority: 1000,
    enabled: true,
    config,
    handler: (ctx: RequestContext) => {
      const phase = getCurrentPhase(ctx);

      if (config.excludePaths?.includes(ctx.path)) {
        return;
      }

      if (phase === 'request') {
        logRequest(ctx, config);
      } else if (phase === 'response') {
        logResponse(ctx, config);
      } else if (phase === 'error') {
        logError(ctx, config);
      }
    },
  };
}

function getCurrentPhase(ctx: RequestContext): string {
  return (ctx.attributes['currentPhase'] as string) || 'unknown';
}

function logRequest(ctx: RequestContext, config: LoggerPluginConfig): void {
  const logData: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    requestId: ctx.requestId,
    type: 'request',
    method: ctx.method,
    path: ctx.path,
    query: ctx.query,
    clientIp: ctx.req.socket.remoteAddress,
  };

  if (config.logHeaders) {
    logData.headers = sanitizeHeaders(ctx.headers);
  }

  if (config.logBody && ctx.body) {
    logData.body = typeof ctx.body === 'string' ? ctx.body : ctx.body.toString('base64');
  }

  console.log(JSON.stringify(logData));
}

function logResponse(ctx: RequestContext, config: LoggerPluginConfig): void {
  const duration = Date.now() - ctx.startTime;

  const logData: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    requestId: ctx.requestId,
    type: 'response',
    statusCode: ctx.response?.statusCode || 0,
    durationMs: duration,
    upstream: ctx.upstream
      ? `${ctx.upstream.host}:${ctx.upstream.port}`
      : 'none',
    terminated: ctx.terminated,
    terminateReason: ctx.terminateReason,
  };

  if (config.logHeaders && ctx.response?.headers) {
    logData.headers = sanitizeHeaders(ctx.response.headers);
  }

  if (config.logBody && ctx.response?.body) {
    logData.body = typeof ctx.response.body === 'string'
      ? ctx.response.body
      : ctx.response.body.toString('base64');
  }

  console.log(JSON.stringify(logData));
}

function logError(ctx: RequestContext, config: LoggerPluginConfig): void {
  const duration = Date.now() - ctx.startTime;

  const logData: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    requestId: ctx.requestId,
    type: 'error',
    error: ctx.error?.message,
    errorStack: ctx.error?.stack,
    durationMs: duration,
  };

  console.error(JSON.stringify(logData));
}

function sanitizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  const sensitiveHeaders = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

  for (const [key, value] of Object.entries(headers)) {
    if (sensitiveHeaders.includes(key.toLowerCase())) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}
