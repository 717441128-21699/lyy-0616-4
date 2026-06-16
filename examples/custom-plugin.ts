import { Plugin, RequestContext, PluginResult } from '../src';

export function createCustomAuthPlugin(): Plugin {
  return {
    name: 'custom-auth',
    version: '1.0.0',
    description: 'Custom authentication plugin',
    phase: 'auth',
    priority: 900,
    enabled: true,
    config: {
      timeout: 5000,
    },
    handler: async (ctx: RequestContext): Promise<PluginResult | void> => {
      const authHeader = ctx.headers['authorization'] as string;

      if (!authHeader) {
        return {
          terminate: true,
          reason: 'Missing authorization header',
          response: {
            statusCode: 401,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Unauthorized' }),
          },
        };
      }

      const user = await validateToken(authHeader);
      if (!user) {
        return {
          terminate: true,
          reason: 'Invalid token',
          response: {
            statusCode: 401,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Invalid token' }),
          },
        };
      }

      ctx.attributes['user'] = user;
    },
    onError: (error: Error, ctx: RequestContext) => {
      console.error(`Custom auth plugin error for request ${ctx.requestId}:`, error);
    },
  };
}

async function validateToken(token: string): Promise<{ id: string; role: string } | null> {
  await new Promise((resolve) => setTimeout(resolve, 10));
  if (token.includes('valid')) {
    return { id: '123', role: 'admin' };
  }
  return null;
}

export function createRequestIdPlugin(): Plugin {
  return {
    name: 'request-id',
    version: '1.0.0',
    description: 'Adds request ID to response headers',
    phase: 'response',
    priority: 100,
    enabled: true,
    handler: (ctx: RequestContext): void => {
      if (ctx.response) {
        ctx.response.headers['X-Request-Id'] = ctx.requestId;
      }
    },
  };
}

export function createMetricsPlugin(): Plugin {
  const metrics = {
    requests: 0,
    errors: 0,
    totalLatency: 0,
  };

  return {
    name: 'metrics',
    version: '1.0.0',
    description: 'Collects request metrics',
    phase: ['request', 'response', 'error'],
    priority: 1000,
    enabled: true,
    handler: (ctx: RequestContext): void => {
      const phase = ctx.attributes['currentPhase'] as string;

      if (phase === 'request') {
        metrics.requests++;
      } else if (phase === 'response') {
        metrics.totalLatency += Date.now() - ctx.startTime;
      } else if (phase === 'error') {
        metrics.errors++;
      }

      ctx.attributes['metrics'] = { ...metrics };
    },
  };
}
