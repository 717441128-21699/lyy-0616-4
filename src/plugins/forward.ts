import { Plugin, RequestContext } from '../types';
import { Forwarder } from '../core/Forwarder';

export function createForwardPlugin(forwarder: Forwarder): Plugin {
  return {
    name: 'forward',
    version: '1.0.0',
    description: 'Upstream request forwarding plugin',
    phase: 'forward',
    priority: 500,
    enabled: true,
    handler: async (ctx: RequestContext) => {
      if (!ctx.matchedRoute) {
        return;
      }

      try {
        ctx.response = await forwarder.forward(ctx);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        ctx.error = err;

        return {
          terminate: true,
          reason: `Forward error: ${err.message}`,
          response: {
            statusCode: 502,
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              error: 'Bad Gateway',
              message: err.message,
            }),
          },
        };
      }
    },
  };
}
