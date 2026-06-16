import { Plugin, RequestContext } from '../types';
import { Router } from '../core/Router';

export function createRoutingPlugin(router: Router): Plugin {
  return {
    name: 'routing',
    version: '1.0.0',
    description: 'Route matching plugin',
    phase: 'routing',
    priority: 800,
    enabled: true,
    handler: (ctx: RequestContext) => {
      const match = router.match(ctx.path, ctx.method as any);

      if (!match) {
        return {
          terminate: true,
          reason: 'Route not found',
          response: {
            statusCode: 404,
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              error: 'Not Found',
              message: `No route found for ${ctx.method} ${ctx.path}`,
            }),
          },
        };
      }

      ctx.matchedRoute = match.route;
      ctx.params = match.params;
    },
  };
}
