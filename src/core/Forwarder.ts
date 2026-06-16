import { RequestContext, GatewayResponse, UpstreamServer, RouteConfig } from '../types';
import { LoadBalancer } from './LoadBalancer';
import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';

export interface RequestRewriteRule {
  type: 'addHeader' | 'removeHeader' | 'setHeader' | 'rewritePath' | 'stripPrefix';
  key?: string;
  value?: string | string[];
  pattern?: string;
  replacement?: string;
}

export interface ResponseRewriteRule {
  type: 'addHeader' | 'removeHeader' | 'setHeader' | 'rewriteBody';
  key?: string;
  value?: string | string[];
  pattern?: string;
  replacement?: string;
}

export class Forwarder {
  private loadBalancer: LoadBalancer;
  private requestRewrites: Map<string, RequestRewriteRule[]> = new Map();
  private responseRewrites: Map<string, ResponseRewriteRule[]> = new Map();

  constructor(loadBalancer: LoadBalancer) {
    this.loadBalancer = loadBalancer;
  }

  addRequestRewrite(routeId: string, rules: RequestRewriteRule[]): void {
    this.requestRewrites.set(routeId, rules);
  }

  addResponseRewrite(routeId: string, rules: ResponseRewriteRule[]): void {
    this.responseRewrites.set(routeId, rules);
  }

  async forward(ctx: RequestContext): Promise<GatewayResponse> {
    const route = ctx.matchedRoute;
    if (!route) {
      throw new Error('No route matched');
    }

    const upstreamServer = ctx.upstream || this.loadBalancer.getNextServer(route.upstreamId, ctx);
    if (!upstreamServer) {
      throw new Error('No available upstream server');
    }

    ctx.upstream = upstreamServer;
    this.loadBalancer.incrementConnections(upstreamServer);

    try {
      return await this.forwardWithRetry(ctx, upstreamServer, route.retryCount || 0);
    } finally {
      this.loadBalancer.decrementConnections(upstreamServer);
    }
  }

  buildUpstreamUrl(
    ctx: RequestContext,
    server: UpstreamServer,
    route: RouteConfig
  ): URL {
    const protocol = server.protocol || 'http';
    let path = ctx.path;

    if (route.stripPrefix && path.startsWith(route.stripPrefix)) {
      path = path.slice(route.stripPrefix.length) || '/';
    }

    const rewriteRules = this.requestRewrites.get(route.id) || [];
    for (const rule of rewriteRules) {
      if (rule.type === 'stripPrefix' && rule.value && typeof rule.value === 'string' && path.startsWith(rule.value)) {
        path = path.slice(rule.value.length) || '/';
      }
    }

    if (route.rewritePath) {
      path = this.interpolatePath(route.rewritePath, ctx.params);
    }

    for (const rule of rewriteRules) {
      if (rule.type === 'rewritePath' && rule.pattern && rule.replacement !== undefined) {
        path = path.replace(new RegExp(rule.pattern), rule.replacement);
      }
    }

    const queryString = Object.keys(ctx.query)
      .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(ctx.query[key])}`)
      .join('&');

    const fullPath = queryString ? `${path}?${queryString}` : path;
    return new URL(fullPath, `${protocol}://${server.host}:${server.port}`);
  }

  private interpolatePath(path: string, params: Record<string, string>): string {
    return path.replace(/:(\w+)/g, (_, key) => {
      return params[key] || `:${key}`;
    });
  }

  private async forwardWithRetry(
    ctx: RequestContext,
    server: UpstreamServer,
    maxRetries: number
  ): Promise<GatewayResponse> {
    let lastError: Error | null = null;
    let attempts = 0;

    while (attempts <= maxRetries) {
      try {
        return await this.doForward(ctx, server);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        attempts++;

        if (attempts <= maxRetries && this.isRetryableError(lastError)) {
          await this.delay(100 * attempts);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new Error('Forward failed');
  }

  private async doForward(
    ctx: RequestContext,
    server: UpstreamServer
  ): Promise<GatewayResponse> {
    const route = ctx.matchedRoute!;
    const upstreamUrl = this.buildUpstreamUrl(ctx, server, route);

    const headers = this.applyRequestRewrites(ctx, route);

    const protocol = server.protocol || 'http';
    const agent = this.loadBalancer.getAgent(protocol);

    const options: http.RequestOptions | https.RequestOptions = {
      method: ctx.method,
      headers,
      agent,
      timeout: route.timeout || 30000,
    };

    return new Promise((resolve, reject) => {
      const httpModule = protocol === 'https' ? https : http;

      const req = httpModule.request(upstreamUrl, options, (res) => {
        const chunks: Buffer[] = [];

        res.on('data', (chunk) => {
          chunks.push(chunk);
        });

        res.on('end', () => {
          const body = Buffer.concat(chunks);
          let response: GatewayResponse = {
            statusCode: res.statusCode || 500,
            headers: res.headers as Record<string, string | string[]>,
            body,
            contentType: res.headers['content-type'],
          };

          response = this.applyResponseRewrites(response, route, ctx);
          resolve(response);
        });

        res.on('error', reject);
      });

      req.on('timeout', () => {
        req.destroy(new Error('Request timeout'));
      });

      req.on('error', reject);

      if (ctx.body) {
        req.write(ctx.body);
      }

      req.end();
    });
  }

  private applyRequestRewrites(
    ctx: RequestContext,
    route: { id: string }
  ): Record<string, string | string[] | undefined> {
    const headers = { ...ctx.headers };
    const rules = this.requestRewrites.get(route.id) || [];

    for (const rule of rules) {
      switch (rule.type) {
        case 'addHeader':
          if (rule.key && rule.value !== undefined) {
            if (headers[rule.key] === undefined) {
              headers[rule.key] = rule.value;
            }
          }
          break;
        case 'setHeader':
          if (rule.key && rule.value !== undefined) {
            headers[rule.key] = rule.value;
          }
          break;
        case 'removeHeader':
          if (rule.key) {
            delete headers[rule.key];
          }
          break;
      }
    }

    delete headers['host'];
    delete headers['content-length'];

    return headers;
  }

  private applyResponseRewrites(
    response: GatewayResponse,
    route: { id: string },
    ctx: RequestContext
  ): GatewayResponse {
    const rules = this.responseRewrites.get(route.id) || [];
    if (rules.length === 0) return response;

    const modifiedResponse = {
      ...response,
      headers: { ...response.headers },
    };

    for (const rule of rules) {
      switch (rule.type) {
        case 'addHeader':
          if (rule.key && rule.value !== undefined) {
            if (modifiedResponse.headers[rule.key] === undefined) {
              modifiedResponse.headers[rule.key] = rule.value;
            }
          }
          break;
        case 'setHeader':
          if (rule.key && rule.value !== undefined) {
            modifiedResponse.headers[rule.key] = rule.value;
          }
          break;
        case 'removeHeader':
          if (rule.key) {
            delete modifiedResponse.headers[rule.key];
          }
          break;
        case 'rewriteBody':
          if (rule.pattern && rule.replacement !== undefined) {
            const bodyStr = typeof modifiedResponse.body === 'string'
              ? modifiedResponse.body
              : modifiedResponse.body?.toString() || '';
            modifiedResponse.body = bodyStr.replace(
              new RegExp(rule.pattern, 'g'),
              rule.replacement
            );
          }
          break;
      }
    }

    return modifiedResponse;
  }

  private isRetryableError(error: Error): boolean {
    const retryableMessages = [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'EPIPE',
      'Request timeout',
    ];
    return retryableMessages.some((msg) => error.message.includes(msg));
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
