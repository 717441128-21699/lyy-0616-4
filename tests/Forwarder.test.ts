import { Forwarder, RequestRewriteRule } from '../src/core/Forwarder';
import { LoadBalancer } from '../src/core/LoadBalancer';
import { RequestContext, RouteConfig, UpstreamServer } from '../src/types';
import { createMock } from './helpers';

function makeCtx(
  path: string,
  params: Record<string, string> = {},
  query: Record<string, string> = {}
): RequestContext {
  const ctx = createMock();
  ctx.path = path;
  ctx.params = params;
  ctx.query = query;
  return ctx;
}

function makeRoute(overrides: Partial<RouteConfig> = {}): RouteConfig {
  return {
    id: 'test-route',
    path: '/api/v1/users/:id',
    methods: ['GET'],
    upstreamId: 'svc',
    ...overrides,
  };
}

function makeServer(overrides: Partial<UpstreamServer> = {}): UpstreamServer {
  return {
    host: 'upstream-host',
    port: 8080,
    protocol: 'http',
    ...overrides,
  };
}

describe('Forwarder - buildUpstreamUrl', () => {
  let forwarder: Forwarder;
  let loadBalancer: LoadBalancer;

  beforeEach(() => {
    loadBalancer = new LoadBalancer();
    forwarder = new Forwarder(loadBalancer);
  });

  afterEach(() => {
    loadBalancer.destroy();
  });

  it('should pass through path unchanged when no rewrite rules', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' });
    const route = makeRoute();
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/api/v1/users/123');
    expect(url.hostname).toBe('upstream-host');
    expect(url.port).toBe('8080');
  });

  it('should preserve query parameters', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' }, { fields: 'name,email', verbose: 'true' });
    const route = makeRoute();
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/api/v1/users/123');
    expect(url.searchParams.get('fields')).toBe('name,email');
    expect(url.searchParams.get('verbose')).toBe('true');
  });

  it('should strip prefix from route config', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' });
    const route = makeRoute({ stripPrefix: '/api/v1' });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/users/123');
  });

  it('should strip prefix and keep query params', () => {
    const ctx = makeCtx('/api/v1/orders/detail', {}, { page: '2' });
    const route = makeRoute({
      path: '/api/v1/orders/*',
      stripPrefix: '/api/v1/orders',
      upstreamId: 'svc',
    });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/detail');
    expect(url.searchParams.get('page')).toBe('2');
  });

  it('should rewrite path with parameter interpolation', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' });
    const route = makeRoute({ rewritePath: '/internal/users/:id/profile' });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/internal/users/123/profile');
  });

  it('should apply stripPrefix before rewritePath', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' });
    const route = makeRoute({
      stripPrefix: '/api/v1',
      rewritePath: '/v2/users/:id',
    });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/v2/users/123');
  });

  it('should combine stripPrefix, rewritePath, and query params', () => {
    const ctx = makeCtx('/api/v1/users/456', { id: '456' }, { expand: 'profile' });
    const route = makeRoute({
      stripPrefix: '/api/v1',
      rewritePath: '/v2/members/:id',
    });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/v2/members/456');
    expect(url.searchParams.get('expand')).toBe('profile');
  });

  it('should apply RequestRewriteRule stripPrefix', () => {
    const ctx = makeCtx('/gateway/api/users', {});
    const route = makeRoute({ path: '/gateway/api/users', id: 'r1' });
    const server = makeServer();

    forwarder.addRequestRewrite('r1', [
      { type: 'stripPrefix', value: '/gateway' },
    ]);

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/api/users');
  });

  it('should apply RequestRewriteRule rewritePath', () => {
    const ctx = makeCtx('/api/v1/users/123', { id: '123' });
    const route = makeRoute({ id: 'r1' });
    const server = makeServer();

    forwarder.addRequestRewrite('r1', [
      { type: 'rewritePath', pattern: '^/api/v1', replacement: '/v2' },
    ]);

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/v2/users/123');
  });

  it('should combine route-level stripPrefix with rule-level rewritePath', () => {
    const ctx = makeCtx('/external/api/v1/users/789', { id: '789' }, { foo: 'bar' });
    const route = makeRoute({
      id: 'r1',
      stripPrefix: '/external',
    });
    const server = makeServer();

    forwarder.addRequestRewrite('r1', [
      { type: 'rewritePath', pattern: '^/api/v1', replacement: '/internal/v2' },
    ]);

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/internal/v2/users/789');
    expect(url.searchParams.get('foo')).toBe('bar');
  });

  it('should default to / when stripPrefix removes entire path', () => {
    const ctx = makeCtx('/api', {});
    const route = makeRoute({ path: '/api', stripPrefix: '/api' });
    const server = makeServer();

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.pathname).toBe('/');
  });

  it('should use https when server protocol is https', () => {
    const ctx = makeCtx('/api/users', {});
    const route = makeRoute({ path: '/api/users' });
    const server = makeServer({ protocol: 'https', port: 443 });

    const url = forwarder.buildUpstreamUrl(ctx, server, route);

    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('upstream-host');
  });
});
