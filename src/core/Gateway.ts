import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { v4 as uuidv4 } from 'uuid';
import { URL } from 'url';
import {
  GatewayConfig,
  RequestContext,
  PluginPhase,
  Plugin,
  RouteConfig,
  UpstreamConfig,
  GatewayResponse,
} from '../types';
import { PluginChain } from './PluginChain';
import { Router } from './Router';
import { LoadBalancer } from './LoadBalancer';
import { Forwarder } from './Forwarder';
import {
  createLoggerPlugin,
  createRoutingPlugin,
  createForwardPlugin,
  createResponsePlugin,
  createMetricsPlugin,
  createAdminPlugin,
  MetricsCollector,
} from '../plugins';

export class Gateway {
  private config: GatewayConfig;
  private pluginChain: PluginChain;
  private router: Router;
  private loadBalancer: LoadBalancer;
  private forwarder: Forwarder;
  private metricsCollector: MetricsCollector;
  private server: Server | null = null;
  private isRunning = false;

  constructor(config: Partial<GatewayConfig> = {}) {
    this.config = this.mergeConfig(config);
    this.pluginChain = new PluginChain();
    this.router = new Router(this.config.routes);
    this.loadBalancer = new LoadBalancer();
    this.forwarder = new Forwarder(this.loadBalancer);
    this.metricsCollector = new MetricsCollector();

    this.initialize();
  }

  private mergeConfig(config: Partial<GatewayConfig>): GatewayConfig {
    return {
      port: config.port || 3000,
      host: config.host || '0.0.0.0',
      plugins: config.plugins || [],
      routes: config.routes || [],
      upstreams: config.upstreams || [],
      global: {
        requestTimeout: config.global?.requestTimeout || 60000,
        maxBodySize: config.global?.maxBodySize || 1024 * 1024,
        trustProxy: config.global?.trustProxy || false,
        ...config.global,
      },
    };
  }

  private initialize(): void {
    for (const upstream of this.config.upstreams) {
      this.loadBalancer.registerUpstream(upstream);
    }

    const corePlugins: Plugin[] = [
      createLoggerPlugin({ logHeaders: false }),
      createMetricsPlugin(this.metricsCollector),
      createRoutingPlugin(this.router),
      createForwardPlugin(this.forwarder),
      createResponsePlugin(),
      createAdminPlugin(
        this.router,
        this.loadBalancer,
        this.pluginChain,
        this.metricsCollector,
        {
          prefix: '/__gateway',
          apiKey: this.config.adminApiKey,
        }
      ),
    ];

    for (const plugin of corePlugins) {
      this.pluginChain.registerPlugin(plugin);
    }

    for (const plugin of this.config.plugins) {
      this.pluginChain.registerPlugin(plugin);
    }
  }

  async start(): Promise<void> {
    if (this.isRunning) return;

    this.server = createServer(this.handleRequest.bind(this));

    return new Promise((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, () => {
        this.isRunning = true;
        console.log(`[Gateway] Server listening on ${this.config.host}:${this.config.port}`);
        resolve();
      });

      this.server!.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    if (!this.isRunning || !this.server) return;

    return new Promise((resolve, reject) => {
      this.server!.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        this.isRunning = false;
        this.loadBalancer.destroy();
        console.log('[Gateway] Server stopped');
        resolve();
      });
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ctx = await this.createContext(req, res);

    try {
      await this.readBody(ctx);
      await this.pluginChain.executePipeline(ctx);
      this.sendResponse(ctx);
    } catch (error) {
      this.handleError(ctx, error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async createContext(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<RequestContext> {
    const url = new URL(req.url || '/', `http://${req.headers.host}`);
    const query: Record<string, string> = {};

    for (const [key, value] of url.searchParams.entries()) {
      query[key] = value;
    }

    return {
      requestId: uuidv4(),
      startTime: Date.now(),
      req,
      res,
      method: req.method || 'GET',
      path: url.pathname,
      query,
      headers: req.headers,
      params: {},
      attributes: {},
      terminated: false,
    };
  }

  private async readBody(ctx: RequestContext): Promise<void> {
    const maxBodySize = this.config.global?.maxBodySize || 1024 * 1024;

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalSize = 0;

      ctx.req.on('data', (chunk: Buffer) => {
        totalSize += chunk.length;
        if (totalSize > maxBodySize) {
          ctx.req.destroy();
          reject(new Error('Request body too large'));
          return;
        }
        chunks.push(chunk);
      });

      ctx.req.on('end', () => {
        if (chunks.length > 0) {
          ctx.body = Buffer.concat(chunks);
        }
        resolve();
      });

      ctx.req.on('error', reject);
    });
  }

  private sendResponse(ctx: RequestContext): void {
    if (ctx.res.headersSent) return;

    const response = ctx.response || {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal Server Error' }),
    };

    this.writeResponse(ctx.res, response);
  }

  private writeResponse(res: ServerResponse, response: GatewayResponse): void {
    res.writeHead(response.statusCode, response.headers);

    if (response.body) {
      res.write(response.body);
    }

    res.end();
  }

  private handleError(ctx: RequestContext, error: Error): void {
    console.error('[Gateway] Unhandled error:', error);

    if (ctx.res.headersSent) return;

    ctx.error = error;
    ctx.response = {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'X-Request-Id': ctx.requestId,
      },
      body: JSON.stringify({
        error: 'Internal Server Error',
        message: error.message,
        requestId: ctx.requestId,
      }),
    };

    this.writeResponse(ctx.res, ctx.response);
  }

  use(plugin: Plugin): void {
    this.pluginChain.registerPlugin(plugin);
  }

  addRoute(route: RouteConfig): void {
    this.router.addRoute(route);
  }

  removeRoute(routeId: string): void {
    this.router.removeRoute(routeId);
  }

  updateRoute(route: RouteConfig): void {
    this.router.updateRoute(route);
  }

  addUpstream(upstream: UpstreamConfig): void {
    this.loadBalancer.registerUpstream(upstream);
  }

  removeUpstream(upstreamId: string): void {
    this.loadBalancer.unregisterUpstream(upstreamId);
  }

  updateUpstream(upstream: UpstreamConfig): void {
    this.loadBalancer.updateUpstream(upstream);
  }

  getRoutes(): RouteConfig[] {
    return this.router.getAllRoutes();
  }

  getUpstreams(): UpstreamConfig[] {
    return this.loadBalancer.getAllUpstreams();
  }

  getPlugins(): { phase: PluginPhase; plugins: string[] }[] {
    return this.pluginChain.listPlugins();
  }

  getStats(): Record<string, unknown> {
    return {
      isRunning: this.isRunning,
      port: this.config.port,
      host: this.config.host,
      routesCount: this.getRoutes().length,
      upstreams: this.loadBalancer.getStats(),
      plugins: this.getPlugins(),
    };
  }

  getPluginChain(): PluginChain {
    return this.pluginChain;
  }

  getRouter(): Router {
    return this.router;
  }

  getLoadBalancer(): LoadBalancer {
    return this.loadBalancer;
  }

  getForwarder(): Forwarder {
    return this.forwarder;
  }
}
