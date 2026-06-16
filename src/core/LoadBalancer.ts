import {
  UpstreamConfig,
  UpstreamServer,
  RequestContext,
  LoadBalancerStrategy,
} from '../types';
import * as http from 'http';
import * as https from 'https';

export class LoadBalancer {
  private upstreams: Map<string, UpstreamConfig> = new Map();
  private strategies: Map<string, LoadBalancerStrategy> = new Map();
  private roundRobinCounters: Map<string, number> = new Map();
  private weightedRoundRobinState: Map<string, { index: number; currentWeight: number }> = new Map();
  private httpAgent: http.Agent;
  private httpsAgent: https.Agent;
  private healthCheckTimers: Map<string, NodeJS.Timeout> = new Map();

  constructor() {
    this.httpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 100,
      maxFreeSockets: 10,
      timeout: 60000,
    });

    this.httpsAgent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 100,
      maxFreeSockets: 10,
      timeout: 60000,
    });

    this.registerDefaultStrategies();
  }

  private registerDefaultStrategies(): void {
    this.strategies.set('roundRobin', this.roundRobin.bind(this));
    this.strategies.set('weightedRoundRobin', this.weightedRoundRobin.bind(this));
    this.strategies.set('leastConnections', this.leastConnections.bind(this));
    this.strategies.set('ipHash', this.ipHash.bind(this));
    this.strategies.set('random', this.random.bind(this));
  }

  registerStrategy(name: string, strategy: LoadBalancerStrategy): void {
    this.strategies.set(name, strategy);
  }

  registerUpstream(config: UpstreamConfig): void {
    this.upstreams.set(config.id, config);

    for (const server of config.servers) {
      server.healthy = server.healthy !== false;
      server.currentConnections = server.currentConnections || 0;
    }

    if (config.healthCheck?.enabled) {
      this.startHealthCheck(config);
    }
  }

  unregisterUpstream(upstreamId: string): void {
    this.stopHealthCheck(upstreamId);
    this.upstreams.delete(upstreamId);
    this.roundRobinCounters.delete(upstreamId);
    this.weightedRoundRobinState.delete(upstreamId);
  }

  updateUpstream(config: UpstreamConfig): void {
    this.unregisterUpstream(config.id);
    this.registerUpstream(config);
  }

  getNextServer(upstreamId: string, ctx?: RequestContext): UpstreamServer | null {
    const upstream = this.upstreams.get(upstreamId);
    if (!upstream) return null;

    const healthyServers = upstream.servers.filter((s) => s.healthy !== false);
    if (healthyServers.length === 0) return null;

    const strategyName = upstream.loadBalanceStrategy || 'roundRobin';
    const strategy = this.strategies.get(strategyName) || this.roundRobin.bind(this);

    return strategy(healthyServers, ctx);
  }

  getAgent(protocol: 'http' | 'https'): http.Agent | https.Agent {
    return protocol === 'https' ? this.httpsAgent : this.httpAgent;
  }

  incrementConnections(server: UpstreamServer): void {
    server.currentConnections = (server.currentConnections || 0) + 1;
  }

  decrementConnections(server: UpstreamServer): void {
    server.currentConnections = Math.max(0, (server.currentConnections || 0) - 1);
  }

  getUpstream(upstreamId: string): UpstreamConfig | undefined {
    return this.upstreams.get(upstreamId);
  }

  getAllUpstreams(): UpstreamConfig[] {
    return Array.from(this.upstreams.values());
  }

  private roundRobin(servers: UpstreamServer[], ctx?: RequestContext): UpstreamServer | null {
    const upstreamId = ctx?.matchedRoute?.upstreamId || 'default';
    const counter = this.roundRobinCounters.get(upstreamId) || 0;
    const server = servers[counter % servers.length];
    this.roundRobinCounters.set(upstreamId, (counter + 1) % servers.length);
    return server;
  }

  private weightedRoundRobin(servers: UpstreamServer[], ctx?: RequestContext): UpstreamServer | null {
    const upstreamId = ctx?.matchedRoute?.upstreamId || 'default';
    const state = this.weightedRoundRobinState.get(upstreamId) || { index: -1, currentWeight: 0 };

    const weights = servers.map((s) => s.weight || 1);
    const gcd = this.gcdArray(weights);
    const maxWeight = Math.max(...weights);

    while (true) {
      state.index = (state.index + 1) % servers.length;
      if (state.index === 0) {
        state.currentWeight = state.currentWeight - gcd;
        if (state.currentWeight <= 0) {
          state.currentWeight = maxWeight;
        }
      }
      if ((servers[state.index].weight || 1) >= state.currentWeight) {
        this.weightedRoundRobinState.set(upstreamId, state);
        return servers[state.index];
      }
    }
  }

  private leastConnections(servers: UpstreamServer[]): UpstreamServer | null {
    let minConnections = Infinity;
    let selectedServer: UpstreamServer | null = null;

    for (const server of servers) {
      const connections = server.currentConnections || 0;
      if (connections < minConnections) {
        minConnections = connections;
        selectedServer = server;
      }
    }

    return selectedServer;
  }

  private ipHash(servers: UpstreamServer[], ctx?: RequestContext): UpstreamServer | null {
    if (!ctx) return this.roundRobin(servers);

    const clientIp = this.getClientIp(ctx);
    const hash = this.consistentHash(clientIp);
    const index = hash % servers.length;
    return servers[index];
  }

  private random(servers: UpstreamServer[]): UpstreamServer | null {
    const index = Math.floor(Math.random() * servers.length);
    return servers[index];
  }

  private gcd(a: number, b: number): number {
    return b === 0 ? a : this.gcd(b, a % b);
  }

  private gcdArray(numbers: number[]): number {
    return numbers.reduce((a, b) => this.gcd(a, b), numbers[0] || 1);
  }

  private getClientIp(ctx: RequestContext): string {
    const xForwardedFor = ctx.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const ips = Array.isArray(xForwardedFor) ? xForwardedFor[0] : xForwardedFor;
      return ips.split(',')[0].trim();
    }
    return ctx.req.socket.remoteAddress || '127.0.0.1';
  }

  private consistentHash(key: string): number {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      const char = key.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash;
    }
    return Math.abs(hash);
  }

  private startHealthCheck(config: UpstreamConfig): void {
    if (!config.healthCheck?.enabled) return;

    const { interval, timeout, path, healthyThreshold, unhealthyThreshold } = config.healthCheck;

    const timer = setInterval(async () => {
      for (const server of config.servers) {
        try {
          const protocol = server.protocol || 'http';
          const url = `${protocol}://${server.host}:${server.port}${path}`;

          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), timeout);

          const response = await fetch(url, {
            method: 'GET',
            signal: controller.signal,
          });

          clearTimeout(timeoutId);

          const isHealthy = response.ok;
          this.updateServerHealth(server, isHealthy, healthyThreshold, unhealthyThreshold);
        } catch (error) {
          this.updateServerHealth(server, false, healthyThreshold, unhealthyThreshold);
        }
      }
    }, interval);

    this.healthCheckTimers.set(config.id, timer);
  }

  private updateServerHealth(
    server: UpstreamServer,
    isHealthy: boolean,
    healthyThreshold: number,
    unhealthyThreshold: number
  ): void {
    const metadata = server as UpstreamServer & {
      consecutiveSuccesses?: number;
      consecutiveFailures?: number;
    };

    if (isHealthy) {
      metadata.consecutiveSuccesses = (metadata.consecutiveSuccesses || 0) + 1;
      metadata.consecutiveFailures = 0;

      if (metadata.consecutiveSuccesses >= healthyThreshold && server.healthy === false) {
        server.healthy = true;
        console.log(`[LoadBalancer] Server ${server.host}:${server.port} is now healthy`);
      }
    } else {
      metadata.consecutiveFailures = (metadata.consecutiveFailures || 0) + 1;
      metadata.consecutiveSuccesses = 0;

      if (metadata.consecutiveFailures >= unhealthyThreshold && server.healthy !== false) {
        server.healthy = false;
        console.log(`[LoadBalancer] Server ${server.host}:${server.port} is now unhealthy`);
      }
    }
  }

  private stopHealthCheck(upstreamId: string): void {
    const timer = this.healthCheckTimers.get(upstreamId);
    if (timer) {
      clearInterval(timer);
      this.healthCheckTimers.delete(upstreamId);
    }
  }

  destroy(): void {
    for (const timer of this.healthCheckTimers.values()) {
      clearInterval(timer);
    }
    this.healthCheckTimers.clear();
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }

  getStats(): Record<string, unknown> {
    const stats: Record<string, unknown> = {};

    for (const [id, upstream] of this.upstreams) {
      stats[id] = {
        name: upstream.name,
        servers: upstream.servers.map((s) => ({
          host: s.host,
          port: s.port,
          healthy: s.healthy,
          currentConnections: s.currentConnections || 0,
          weight: s.weight || 1,
        })),
        strategy: upstream.loadBalanceStrategy || 'roundRobin',
      };
    }

    return stats;
  }
}
