import { Plugin, RequestContext } from '../types';

export function createResponsePlugin(): Plugin {
  return {
    name: 'response',
    version: '1.0.0',
    description: 'Response handling plugin',
    phase: 'response',
    priority: 400,
    enabled: true,
    handler: (ctx: RequestContext) => {
      if (!ctx.response) {
        ctx.response = {
          statusCode: 200,
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ message: 'OK' }),
        };
      }

      const corsHeaders = ctx.attributes['corsHeaders'] as Record<string, string>;
      if (corsHeaders) {
        ctx.response.headers = {
          ...ctx.response.headers,
          ...corsHeaders,
        };
      }

      const rateLimit = ctx.attributes['rateLimit'] as {
        limit: number;
        remaining: number;
        reset: number;
      };
      if (rateLimit) {
        ctx.response.headers['X-RateLimit-Limit'] = String(rateLimit.limit);
        ctx.response.headers['X-RateLimit-Remaining'] = String(rateLimit.remaining);
        ctx.response.headers['X-RateLimit-Reset'] = String(rateLimit.reset);
      }

      ctx.response.headers['X-Request-Id'] = ctx.requestId;
      ctx.response.headers['X-Gateway-Duration'] = String(Date.now() - ctx.startTime);
    },
  };
}
