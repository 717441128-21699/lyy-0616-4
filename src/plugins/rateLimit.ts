import { Plugin, RequestContext } from '../types';
import { LRUCache } from 'lru-cache';

export interface RateLimitPluginConfig {
  limit: number;
  windowMs: number;
  keyGenerator?: (ctx: RequestContext) => string;
  excludePaths?: string[];
  includeHeaders?: boolean;
}

interface RateLimitInfo {
  count: number;
  resetTime: number;
}

export function createRateLimitPlugin(config: RateLimitPluginConfig): Plugin<RateLimitPluginConfig> {
  const cache = new LRUCache<string, RateLimitInfo>({
    max: 10000,
    ttl: config.windowMs,
  });

  return {
    name: 'rateLimit',
    version: '1.0.0',
    description: 'Rate limiting plugin using sliding window algorithm',
    phase: 'request',
    priority: 950,
    enabled: true,
    config,
    handler: (ctx: RequestContext) => {
      if (config.excludePaths?.includes(ctx.path)) {
        return;
      }

      const key = config.keyGenerator
        ? config.keyGenerator(ctx)
        : defaultKeyGenerator(ctx);

      const now = Date.now();
      let info = cache.get(key);

      if (!info || now >= info.resetTime) {
        info = {
          count: 0,
          resetTime: now + config.windowMs,
        };
      }

      info.count++;
      cache.set(key, info);

      const remaining = Math.max(0, config.limit - info.count);
      const resetSeconds = Math.ceil((info.resetTime - now) / 1000);

      if (config.includeHeaders) {
        ctx.attributes['rateLimit'] = {
          limit: config.limit,
          remaining,
          reset: resetSeconds,
        };
      }

      if (info.count > config.limit) {
        const responseHeaders: Record<string, string | string[]> = {
          'Content-Type': 'application/json',
        };

        if (config.includeHeaders) {
          responseHeaders['X-RateLimit-Limit'] = String(config.limit);
          responseHeaders['X-RateLimit-Remaining'] = String(0);
          responseHeaders['X-RateLimit-Reset'] = String(resetSeconds);
          responseHeaders['Retry-After'] = String(resetSeconds);
        }

        return {
          terminate: true,
          reason: 'Rate limit exceeded',
          response: {
            statusCode: 429,
            headers: responseHeaders,
            body: JSON.stringify({
              error: 'Too Many Requests',
              message: `Rate limit exceeded. Try again in ${resetSeconds} seconds.`,
              limit: config.limit,
              resetAfter: resetSeconds,
            }),
          },
        };
      }
    },
  };
}

function defaultKeyGenerator(ctx: RequestContext): string {
  const xForwardedFor = ctx.headers['x-forwarded-for'];
  const clientIp = xForwardedFor
    ? (Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor).split(',')[0].trim()
    : ctx.req.socket.remoteAddress || 'unknown';

  return `${clientIp}:${ctx.method}:${ctx.path}`;
}
