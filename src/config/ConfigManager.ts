import { RouteConfig, UpstreamConfig, Plugin } from '../types';
import { Gateway } from '../core/Gateway';
import * as fs from 'fs';
import * as path from 'path';

export interface GatewayConfigFile {
  port: number;
  host?: string;
  global?: {
    requestTimeout?: number;
    maxBodySize?: number;
    trustProxy?: boolean;
  };
  routes: RouteConfig[];
  upstreams: UpstreamConfig[];
  plugins?: Array<{ name: string; config?: Record<string, unknown> }>;
}

export class ConfigManager {
  private gateway: Gateway;
  private configPath?: string;
  private watcher?: fs.FSWatcher;

  constructor(gateway: Gateway, configPath?: string) {
    this.gateway = gateway;
    this.configPath = configPath;
  }

  loadConfig(config: GatewayConfigFile): void {
    for (const upstream of config.upstreams) {
      this.gateway.addUpstream(upstream);
    }

    for (const route of config.routes) {
      this.gateway.addRoute(route);
    }
  }

  async loadConfigFromFile(filePath: string): Promise<void> {
    this.configPath = filePath;
    const content = await fs.promises.readFile(filePath, 'utf-8');
    const config = JSON.parse(content) as GatewayConfigFile;
    this.loadConfig(config);
  }

  watchConfig(): void {
    if (!this.configPath) {
      throw new Error('Config path not set. Call loadConfigFromFile first.');
    }

    const configPath = this.configPath;
    this.watcher = fs.watch(path.dirname(configPath), (event, filename) => {
      if (filename === path.basename(configPath) && event === 'change') {
        console.log('[ConfigManager] Config file changed, reloading...');
        this.reloadConfig().catch((err) => {
          console.error('[ConfigManager] Failed to reload config:', err);
        });
      }
    });
  }

  async reloadConfig(): Promise<void> {
    if (!this.configPath) return;

    try {
      const content = await fs.promises.readFile(this.configPath, 'utf-8');
      const config = JSON.parse(content) as GatewayConfigFile;

      const existingRoutes = this.gateway.getRoutes();
      for (const route of existingRoutes) {
        this.gateway.removeRoute(route.id);
      }

      const existingUpstreams = this.gateway.getUpstreams();
      for (const upstream of existingUpstreams) {
        this.gateway.removeUpstream(upstream.id);
      }

      this.loadConfig(config);
      console.log('[ConfigManager] Config reloaded successfully');
    } catch (error) {
      console.error('[ConfigManager] Failed to reload config:', error);
      throw error;
    }
  }

  addRoute(route: RouteConfig): void {
    this.gateway.addRoute(route);
  }

  removeRoute(routeId: string): void {
    this.gateway.removeRoute(routeId);
  }

  updateRoute(route: RouteConfig): void {
    this.gateway.updateRoute(route);
  }

  addUpstream(upstream: UpstreamConfig): void {
    this.gateway.addUpstream(upstream);
  }

  removeUpstream(upstreamId: string): void {
    this.gateway.removeUpstream(upstreamId);
  }

  updateUpstream(upstream: UpstreamConfig): void {
    this.gateway.updateUpstream(upstream);
  }

  addPlugin(plugin: Plugin): void {
    this.gateway.use(plugin);
  }

  getRoutes(): RouteConfig[] {
    return this.gateway.getRoutes();
  }

  getUpstreams(): UpstreamConfig[] {
    return this.gateway.getUpstreams();
  }

  stopWatching(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = undefined;
    }
  }
}
