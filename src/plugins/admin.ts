import { Plugin, RequestContext, GatewayResponse } from '../types';
import { Router } from '../core/Router';
import { LoadBalancer } from '../core/LoadBalancer';
import { PluginChain } from '../core/PluginChain';
import { MetricsCollector } from './metrics';

export interface AdminPluginOptions {
  prefix?: string;
  apiKey?: string;
}

export function createAdminPlugin(
  router: Router,
  loadBalancer: LoadBalancer,
  pluginChain: PluginChain,
  metricsCollector: MetricsCollector,
  options: AdminPluginOptions = {}
): Plugin {
  const prefix = options.prefix || '/__gateway';
  const apiKey = options.apiKey;

  const json = (statusCode: number, data: unknown): GatewayResponse => ({
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data, null, 2),
  });

  const notFound = (): GatewayResponse =>
    json(404, { error: 'Not Found', message: 'Admin endpoint not found' });

  const checkAuth = (ctx: RequestContext): GatewayResponse | null => {
    if (!apiKey) return null;
    const key = ctx.headers['x-admin-key'] as string;
    if (key !== apiKey) {
      return json(401, { error: 'Unauthorized', message: 'Admin API key required' });
    }
    return null;
  };

  const listRoutes = (): GatewayResponse => {
    const routes = router.getAllRoutes().map((r) => ({
      id: r.id,
      path: r.path,
      methods: r.methods,
      priority: r.priority || 0,
      upstreamId: r.upstreamId,
      enabled: r.enabled !== false,
      stripPrefix: r.stripPrefix,
      rewritePath: r.rewritePath,
      timeout: r.timeout,
      retryCount: r.retryCount,
    }));
    return json(200, { routes, total: routes.length });
  };

  const getRoute = (id: string): GatewayResponse => {
    const route = router.getRouteById(id);
    if (!route) return notFound();
    return json(200, { route });
  };

  const setRouteEnabled = (id: string, enabled: boolean): GatewayResponse => {
    const route = router.getRouteById(id);
    if (!route) return notFound();
    route.enabled = enabled;
    router.updateRoute(route);
    return json(200, { success: true, route: { id, enabled } });
  };

  const listUpstreams = (): GatewayResponse => {
    const upstreams = loadBalancer.getAllUpstreams().map((u) => ({
      id: u.id,
      name: u.name,
      strategy: u.loadBalanceStrategy || 'roundRobin',
      servers: u.servers.map((s) => ({
        host: s.host,
        port: s.port,
        protocol: s.protocol || 'http',
        weight: s.weight || 1,
        healthy: s.healthy !== false,
        currentConnections: s.currentConnections || 0,
      })),
    }));
    return json(200, { upstreams, total: upstreams.length });
  };

  const getUpstream = (id: string): GatewayResponse => {
    const upstream = loadBalancer.getUpstream(id);
    if (!upstream) return notFound();
    return json(200, { upstream });
  };

  const listPlugins = (): GatewayResponse => {
    const phases = pluginChain.getAllPhases();
    const result = phases.map((phase) => ({
      phase,
      plugins: pluginChain.getPluginsByPhase(phase).map((p) => ({
        name: p.name,
        version: p.version,
        enabled: p.enabled !== false,
        priority: p.priority,
        description: p.description,
      })),
    }));
    return json(200, { phases: result });
  };

  const setPluginEnabled = (name: string, enabled: boolean): GatewayResponse => {
    const ok = pluginChain.setPluginEnabled(name, enabled);
    if (!ok) {
      return json(404, { error: 'Plugin not found' });
    }
    return json(200, { success: true, plugin: { name, enabled } });
  };

  const getStats = (): GatewayResponse => {
    const metrics = metricsCollector.getMetrics();
    return json(200, {
      totalRequests: metrics.totalRequests,
      success: metrics.success,
      failures: metrics.failures,
      rateLimitDenied: metrics.rateLimitDenied,
      authFailed: metrics.authFailed,
      upstreamErrors: metrics.upstreamErrors,
      notFound: metrics.notFound,
      avgDurationMs:
        metrics.totalRequests > 0
          ? Math.round(metrics.totalDurationMs / metrics.totalRequests)
          : 0,
      statusCodes: {
        '2xx': metrics.statusCodes['2xx'],
        '3xx': metrics.statusCodes['3xx'],
        '4xx': metrics.statusCodes['4xx'],
        '5xx': metrics.statusCodes['5xx'],
        byCode: metrics.statusCodes.byCode,
      },
    });
  };

  const getMetrics = (): GatewayResponse => {
    const metrics = metricsCollector.getMetrics();
    return json(200, { metrics });
  };

  const getHome = (): GatewayResponse =>
    json(200, {
      service: 'plugin-gateway',
      version: '1.0.0',
      endpoints: [
        'GET /routes',
        'GET /routes/:id',
        'PUT /routes/:id/enable',
        'PUT /routes/:id/disable',
        'GET /upstreams',
        'GET /upstreams/:id',
        'GET /plugins',
        'PUT /plugins/:name/enable',
        'PUT /plugins/:name/disable',
        'GET /stats',
        'GET /metrics',
      ],
    });

  const parseParam = (subPath: string, prefixStr: string, suffix?: string): string | null => {
    if (!subPath.startsWith(prefixStr)) return null;
    let rest = subPath.slice(prefixStr.length);
    if (suffix) {
      if (!rest.endsWith(suffix)) return null;
      rest = rest.slice(0, -suffix.length);
    }
    return rest && !rest.includes('/') ? rest : null;
  };

  const handle = async (ctx: RequestContext): Promise<GatewayResponse | null> => {
    const path = ctx.path;
    if (!path.startsWith(prefix)) return null;

    const authError = checkAuth(ctx);
    if (authError) return authError;

    const subPath = path.slice(prefix.length) || '/';
    const method = ctx.method;

    if (method === 'GET') {
      if (subPath === '/' || subPath === '') return getHome();
      if (subPath === '/routes') return listRoutes();
      if (subPath === '/upstreams') return listUpstreams();
      if (subPath === '/plugins') return listPlugins();
      if (subPath === '/stats') return getStats();
      if (subPath === '/metrics') return getMetrics();

      const routeId = parseParam(subPath, '/routes/');
      if (routeId) return getRoute(routeId);

      const upId = parseParam(subPath, '/upstreams/');
      if (upId) return getUpstream(upId);
    }

    if (method === 'PUT') {
      const enableRouteId = parseParam(subPath, '/routes/', '/enable');
      if (enableRouteId) return setRouteEnabled(enableRouteId, true);

      const disableRouteId = parseParam(subPath, '/routes/', '/disable');
      if (disableRouteId) return setRouteEnabled(disableRouteId, false);

      const enablePlugin = parseParam(subPath, '/plugins/', '/enable');
      if (enablePlugin) return setPluginEnabled(enablePlugin, true);

      const disablePlugin = parseParam(subPath, '/plugins/', '/disable');
      if (disablePlugin) return setPluginEnabled(disablePlugin, false);
    }

    return notFound();
  };

  return {
    name: 'admin',
    version: '1.0.0',
    description: 'Gateway admin API',
    phase: 'request',
    priority: 2000,
    enabled: true,
    handler: async (ctx: RequestContext) => {
      const response = await handle(ctx);
      if (response) {
        return {
          terminate: true,
          reason: 'admin-api-response',
          response,
        };
      }
    },
  };
}
