import { Router } from '../src/core/Router';
import { RouteConfig } from '../src/types';

describe('Router', () => {
  let router: Router;

  beforeEach(() => {
    router = new Router();
  });

  describe('static routes', () => {
    it('should match exact static paths', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/users', 'GET');
      expect(match).not.toBeNull();
      expect(match?.route.id).toBe('1');
      expect(match?.params).toEqual({});
    });

    it('should return null for non-matching path', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/orders', 'GET');
      expect(match).toBeNull();
    });

    it('should return null for non-matching method', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['POST'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/users', 'GET');
      expect(match).toBeNull();
    });

    it('should match wildcard method', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['*'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const getMatch = router.match('/api/users', 'GET');
      const postMatch = router.match('/api/users', 'POST');

      expect(getMatch?.route.id).toBe('1');
      expect(postMatch?.route.id).toBe('1');
    });
  });

  describe('path parameters', () => {
    it('should extract path parameters', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users/:id',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/users/123', 'GET');
      expect(match).not.toBeNull();
      expect(match?.params.id).toBe('123');
    });

    it('should extract multiple path parameters', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users/:userId/posts/:postId',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/users/123/posts/456', 'GET');
      expect(match?.params).toEqual({ userId: '123', postId: '456' });
    });
  });

  describe('wildcards', () => {
    it('should match single segment wildcard', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/*/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/api/v1/users', 'GET');
      expect(match).not.toBeNull();
      expect(match?.route.id).toBe('1');
    });

    it('should match catch-all wildcard', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/static/**',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/static/css/style.css', 'GET');
      expect(match).not.toBeNull();
      expect(match?.params['**']).toBe('css/style.css');
    });

    it('should match catch-all at root', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/**',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match = router.match('/any/path/here', 'GET');
      expect(match).not.toBeNull();
      expect(match?.params['**']).toBe('any/path/here');
    });
  });

  describe('specificity', () => {
    it('should prefer static path over parameter', () => {
      const staticRoute: RouteConfig = {
        id: 'static',
        path: '/api/users/me',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      const paramRoute: RouteConfig = {
        id: 'param',
        path: '/api/users/:id',
        methods: ['GET'],
        upstreamId: 'service-2',
      };
      router.addRoute(paramRoute);
      router.addRoute(staticRoute);

      const match = router.match('/api/users/me', 'GET');
      expect(match?.route.id).toBe('static');
    });

    it('should prefer parameter over wildcard', () => {
      const paramRoute: RouteConfig = {
        id: 'param',
        path: '/api/:version/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      const wildcardRoute: RouteConfig = {
        id: 'wildcard',
        path: '/api/*/users',
        methods: ['GET'],
        upstreamId: 'service-2',
      };
      router.addRoute(wildcardRoute);
      router.addRoute(paramRoute);

      const match = router.match('/api/v1/users', 'GET');
      expect(match?.route.id).toBe('param');
    });

    it('should prefer wildcard over catch-all', () => {
      const wildcardRoute: RouteConfig = {
        id: 'wildcard',
        path: '/api/*/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      const catchAllRoute: RouteConfig = {
        id: 'catchall',
        path: '/api/**',
        methods: ['GET'],
        upstreamId: 'service-2',
      };
      router.addRoute(catchAllRoute);
      router.addRoute(wildcardRoute);

      const match = router.match('/api/v1/users', 'GET');
      expect(match?.route.id).toBe('wildcard');
    });

    it('should prefer longer paths over shorter ones', () => {
      const longRoute: RouteConfig = {
        id: 'long',
        path: '/api/v1/users/:id/posts',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      const shortRoute: RouteConfig = {
        id: 'short',
        path: '/api/v1/users/:id',
        methods: ['GET'],
        upstreamId: 'service-2',
      };
      router.addRoute(shortRoute);
      router.addRoute(longRoute);

      const match = router.match('/api/v1/users/123/posts', 'GET');
      expect(match?.route.id).toBe('long');
    });

    it('should prefer path specificity over explicit priority', () => {
      const staticLowPriority: RouteConfig = {
        id: 'static-low',
        path: '/api/users/me',
        methods: ['GET'],
        priority: 1,
        upstreamId: 'service-1',
      };
      const paramHighPriority: RouteConfig = {
        id: 'param-high',
        path: '/api/users/:id',
        methods: ['GET'],
        priority: 100,
        upstreamId: 'service-2',
      };
      router.addRoute(staticLowPriority);
      router.addRoute(paramHighPriority);

      const match = router.match('/api/users/me', 'GET');
      expect(match?.route.id).toBe('static-low');
    });

    it('should use priority as tiebreaker within same path specificity', () => {
      const lowPriorityParam: RouteConfig = {
        id: 'param-low',
        path: '/api/:resource/:id',
        methods: ['GET'],
        priority: 1,
        upstreamId: 'service-1',
      };
      const highPriorityParam: RouteConfig = {
        id: 'param-high',
        path: '/api/:resource/:id',
        methods: ['GET'],
        priority: 100,
        upstreamId: 'service-2',
      };
      router.addRoute(lowPriorityParam);
      router.addRoute(highPriorityParam);

      const match = router.match('/api/users/123', 'GET');
      expect(match?.route.id).toBe('param-high');
    });
  });

  describe('caching', () => {
    it('should cache match results', () => {
      const route: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route);

      const match1 = router.match('/api/users', 'GET');
      const match2 = router.match('/api/users', 'GET');

      expect(match1).toBe(match2);
    });

    it('should clear cache when routes are added', () => {
      const route1: RouteConfig = {
        id: '1',
        path: '/api/users',
        methods: ['GET'],
        upstreamId: 'service-1',
      };
      router.addRoute(route1);
      router.match('/api/users', 'GET');

      const route2: RouteConfig = {
        id: '2',
        path: '/api/users/me',
        methods: ['GET'],
        upstreamId: 'service-2',
      };
      router.addRoute(route2);

      const match = router.match('/api/users/me', 'GET');
      expect(match?.route.id).toBe('2');
    });
  });
});
