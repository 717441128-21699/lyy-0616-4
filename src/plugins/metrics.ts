import { Plugin, RequestContext } from '../types';

export interface StatusCodeStats {
  '2xx': number;
  '3xx': number;
  '4xx': number;
  '5xx': number;
  byCode: Record<number, number>;
}

export interface RouteMetrics {
  routeId: string;
  requests: number;
  success: number;
  failures: number;
  totalDurationMs: number;
  minDurationMs: number;
  maxDurationMs: number;
  statusCodes: StatusCodeStats;
  errorTypes: Record<string, number>;
}

export interface UpstreamMetrics {
  upstreamId: string;
  requests: number;
  success: number;
  failures: number;
  totalDurationMs: number;
  statusCodes: StatusCodeStats;
}

export interface GatewayMetrics {
  totalRequests: number;
  success: number;
  failures: number;
  totalDurationMs: number;
  statusCodes: StatusCodeStats;
  errorTypes: Record<string, number>;
  byRoute: Record<string, RouteMetrics>;
  byUpstream: Record<string, UpstreamMetrics>;
  rateLimitDenied: number;
  authFailed: number;
  upstreamErrors: number;
  notFound: number;
}

function createStatusCodeStats(): StatusCodeStats {
  return { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, byCode: {} };
}

function createRouteMetrics(routeId: string): RouteMetrics {
  return {
    routeId,
    requests: 0,
    success: 0,
    failures: 0,
    totalDurationMs: 0,
    minDurationMs: Infinity,
    maxDurationMs: 0,
    statusCodes: createStatusCodeStats(),
    errorTypes: {},
  };
}

function createUpstreamMetrics(upstreamId: string): UpstreamMetrics {
  return {
    upstreamId,
    requests: 0,
    success: 0,
    failures: 0,
    totalDurationMs: 0,
    statusCodes: createStatusCodeStats(),
  };
}

function recordStatusCode(stats: StatusCodeStats, code: number): void {
  stats.byCode[code] = (stats.byCode[code] || 0) + 1;
  if (code >= 200 && code < 300) stats['2xx']++;
  else if (code >= 300 && code < 400) stats['3xx']++;
  else if (code >= 400 && code < 500) stats['4xx']++;
  else if (code >= 500) stats['5xx']++;
}

export class MetricsCollector {
  private totalRequests = 0;
  private success = 0;
  private failures = 0;
  private totalDurationMs = 0;
  private statusCodes = createStatusCodeStats();
  private errorTypes: Record<string, number> = {};

  private byRoute: Map<string, RouteMetrics> = new Map();
  private byUpstream: Map<string, UpstreamMetrics> = new Map();

  private rateLimitDenied = 0;
  private authFailed = 0;
  private upstreamErrors = 0;
  private notFound = 0;

  recordRequest(ctx: RequestContext): void {
    this.totalRequests++;

    const duration = Date.now() - ctx.startTime;
    const statusCode = ctx.response?.statusCode || 0;
    const isError = statusCode >= 400 || ctx.error;

    this.totalDurationMs += duration;
    recordStatusCode(this.statusCodes, statusCode);

    if (isError) {
      this.failures++;
    } else {
      this.success++;
    }

    if (statusCode === 429) {
      this.rateLimitDenied++;
    }
    if (statusCode === 401 || statusCode === 403) {
      this.authFailed++;
    }
    if (statusCode === 404) {
      this.notFound++;
    }
    if (statusCode === 502 || statusCode === 503 || statusCode === 504) {
      this.upstreamErrors++;
    }

    if (ctx.error) {
      const errType = ctx.error.name || 'Error';
      this.errorTypes[errType] = (this.errorTypes[errType] || 0) + 1;
    }

    if (ctx.matchedRoute) {
      const routeId = ctx.matchedRoute.id;
      if (!this.byRoute.has(routeId)) {
        this.byRoute.set(routeId, createRouteMetrics(routeId));
      }
      const rm = this.byRoute.get(routeId)!;
      rm.requests++;
      rm.totalDurationMs += duration;
      recordStatusCode(rm.statusCodes, statusCode);
      if (isError) {
        rm.failures++;
      } else {
        rm.success++;
      }
      if (duration < rm.minDurationMs) rm.minDurationMs = duration;
      if (duration > rm.maxDurationMs) rm.maxDurationMs = duration;
      if (ctx.error) {
        const errType = ctx.error.name || 'Error';
        rm.errorTypes[errType] = (rm.errorTypes[errType] || 0) + 1;
      }
    }

    if (ctx.upstream && ctx.matchedRoute) {
      const upstreamId = ctx.matchedRoute.upstreamId;
      if (!this.byUpstream.has(upstreamId)) {
        this.byUpstream.set(upstreamId, createUpstreamMetrics(upstreamId));
      }
      const um = this.byUpstream.get(upstreamId)!;
      um.requests++;
      um.totalDurationMs += duration;
      recordStatusCode(um.statusCodes, statusCode);
      if (isError) {
        um.failures++;
      } else {
        um.success++;
      }
    }
  }

  getMetrics(): GatewayMetrics {
    const byRoute: Record<string, RouteMetrics> = {};
    for (const [id, m] of this.byRoute) {
      byRoute[id] = {
        ...m,
        minDurationMs: m.minDurationMs === Infinity ? 0 : m.minDurationMs,
      };
    }

    const byUpstream: Record<string, UpstreamMetrics> = {};
    for (const [id, m] of this.byUpstream) {
      byUpstream[id] = { ...m };
    }

    return {
      totalRequests: this.totalRequests,
      success: this.success,
      failures: this.failures,
      totalDurationMs: this.totalDurationMs,
      statusCodes: { ...this.statusCodes, byCode: { ...this.statusCodes.byCode } },
      errorTypes: { ...this.errorTypes },
      byRoute,
      byUpstream,
      rateLimitDenied: this.rateLimitDenied,
      authFailed: this.authFailed,
      upstreamErrors: this.upstreamErrors,
      notFound: this.notFound,
    };
  }

  reset(): void {
    this.totalRequests = 0;
    this.success = 0;
    this.failures = 0;
    this.totalDurationMs = 0;
    this.statusCodes = createStatusCodeStats();
    this.errorTypes = {};
    this.byRoute.clear();
    this.byUpstream.clear();
    this.rateLimitDenied = 0;
    this.authFailed = 0;
    this.upstreamErrors = 0;
    this.notFound = 0;
  }
}

export function createMetricsPlugin(collector: MetricsCollector): Plugin {
  return {
    name: 'metrics',
    version: '1.0.0',
    description: 'Collects request metrics',
    phase: ['response', 'error'],
    priority: 100,
    enabled: true,
    handler: (ctx: RequestContext) => {
      const phase = ctx.attributes['currentPhase'] as string;
      if (phase === 'response') {
        collector.recordRequest(ctx);
      } else if (phase === 'error') {
        if (!ctx.response) {
          ctx.response = {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Internal Server Error' }),
          };
        }
        collector.recordRequest(ctx);
      }
    },
  };
}
