import { LoadBalancer } from '../src/core/LoadBalancer';
import { UpstreamConfig, UpstreamServer } from '../src/types';

describe('LoadBalancer', () => {
  let loadBalancer: LoadBalancer;

  beforeEach(() => {
    loadBalancer = new LoadBalancer();
  });

  afterEach(() => {
    loadBalancer.destroy();
  });

  describe('registerUpstream', () => {
    it('should register an upstream with servers', () => {
      const upstream: UpstreamConfig = {
        id: 'service-1',
        name: 'Service 1',
        servers: [
          { host: 'localhost', port: 8080 },
          { host: 'localhost', port: 8081 },
        ],
      };

      loadBalancer.registerUpstream(upstream);

      const registered = loadBalancer.getUpstream('service-1');
      expect(registered).toEqual(upstream);
      expect(registered?.servers[0].healthy).toBe(true);
    });
  });

  describe('getNextServer', () => {
    describe('round-robin', () => {
      it('should distribute requests evenly', () => {
        const upstream: UpstreamConfig = {
          id: 'service-1',
          name: 'Service 1',
          loadBalanceStrategy: 'roundRobin',
          servers: [
            { host: 'server-1', port: 8080 },
            { host: 'server-2', port: 8080 },
            { host: 'server-3', port: 8080 },
          ],
        };

        loadBalancer.registerUpstream(upstream);

        const results: string[] = [];
        for (let i = 0; i < 6; i++) {
          const server = loadBalancer.getNextServer('service-1');
          results.push(server?.host || 'null');
        }

        expect(results).toEqual([
          'server-1', 'server-2', 'server-3',
          'server-1', 'server-2', 'server-3',
        ]);
      });
    });

    describe('weighted round-robin', () => {
      it('should distribute requests based on weights', () => {
        const upstream: UpstreamConfig = {
          id: 'service-1',
          name: 'Service 1',
          loadBalanceStrategy: 'weightedRoundRobin',
          servers: [
            { host: 'server-1', port: 8080, weight: 3 },
            { host: 'server-2', port: 8080, weight: 1 },
          ],
        };

        loadBalancer.registerUpstream(upstream);

        const results: string[] = [];
        for (let i = 0; i < 4; i++) {
          const server = loadBalancer.getNextServer('service-1');
          results.push(server?.host || 'null');
        }

        const server1Count = results.filter((h) => h === 'server-1').length;
        const server2Count = results.filter((h) => h === 'server-2').length;

        expect(server1Count).toBe(3);
        expect(server2Count).toBe(1);
      });
    });

    describe('least connections', () => {
      it('should select server with least connections', () => {
        const upstream: UpstreamConfig = {
          id: 'service-1',
          name: 'Service 1',
          loadBalanceStrategy: 'leastConnections',
          servers: [
            { host: 'server-1', port: 8080, currentConnections: 5 },
            { host: 'server-2', port: 8080, currentConnections: 1 },
            { host: 'server-3', port: 8080, currentConnections: 3 },
          ],
        };

        loadBalancer.registerUpstream(upstream);

        const server = loadBalancer.getNextServer('service-1');
        expect(server?.host).toBe('server-2');
      });
    });

    describe('ip hash', () => {
      it('should consistently route same IP to same server', () => {
        const upstream: UpstreamConfig = {
          id: 'service-1',
          name: 'Service 1',
          loadBalanceStrategy: 'ipHash',
          servers: [
            { host: 'server-1', port: 8080 },
            { host: 'server-2', port: 8080 },
            { host: 'server-3', port: 8080 },
          ],
        };

        loadBalancer.registerUpstream(upstream);

        const mockCtx: any = {
          req: { socket: { remoteAddress: '192.168.1.100' } },
          headers: {},
        };

        const server1 = loadBalancer.getNextServer('service-1', mockCtx);
        const server2 = loadBalancer.getNextServer('service-1', mockCtx);
        const server3 = loadBalancer.getNextServer('service-1', mockCtx);

        expect(server1?.host).toBe(server2?.host);
        expect(server2?.host).toBe(server3?.host);
      });
    });

    it('should skip unhealthy servers', () => {
      const upstream: UpstreamConfig = {
        id: 'service-1',
        name: 'Service 1',
        loadBalanceStrategy: 'roundRobin',
        servers: [
          { host: 'server-1', port: 8080, healthy: false },
          { host: 'server-2', port: 8080, healthy: true },
        ],
      };

      loadBalancer.registerUpstream(upstream);

      for (let i = 0; i < 5; i++) {
        const server = loadBalancer.getNextServer('service-1');
        expect(server?.host).toBe('server-2');
      }
    });

    it('should return null when no healthy servers', () => {
      const upstream: UpstreamConfig = {
        id: 'service-1',
        name: 'Service 1',
        servers: [
          { host: 'server-1', port: 8080, healthy: false },
          { host: 'server-2', port: 8080, healthy: false },
        ],
      };

      loadBalancer.registerUpstream(upstream);

      const server = loadBalancer.getNextServer('service-1');
      expect(server).toBeNull();
    });
  });

  describe('connection tracking', () => {
    it('should increment and decrement connections', () => {
      const server: UpstreamServer = { host: 'localhost', port: 8080 };

      loadBalancer.incrementConnections(server);
      expect(server.currentConnections).toBe(1);

      loadBalancer.incrementConnections(server);
      expect(server.currentConnections).toBe(2);

      loadBalancer.decrementConnections(server);
      expect(server.currentConnections).toBe(1);
    });

    it('should not go below zero', () => {
      const server: UpstreamServer = { host: 'localhost', port: 8080 };

      loadBalancer.decrementConnections(server);
      expect(server.currentConnections).toBe(0);
    });
  });

  describe('custom strategy', () => {
    it('should use custom strategy when registered', () => {
      const customStrategy = jest.fn((servers: UpstreamServer[]) => servers[servers.length - 1]);

      loadBalancer.registerStrategy('alwaysLast', customStrategy);

      const upstream: UpstreamConfig = {
        id: 'service-1',
        name: 'Service 1',
        loadBalanceStrategy: 'alwaysLast',
        servers: [
          { host: 'server-1', port: 8080 },
          { host: 'server-2', port: 8080 },
          { host: 'server-3', port: 8080 },
        ],
      };

      loadBalancer.registerUpstream(upstream);

      const server = loadBalancer.getNextServer('service-1');
      expect(server?.host).toBe('server-3');
      expect(customStrategy).toHaveBeenCalled();
    });
  });
});
