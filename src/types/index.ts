import { IncomingMessage, ServerResponse } from 'http';

export interface RequestContext {
  requestId: string;
  startTime: number;
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  body?: Buffer | string;
  bodyParsed?: unknown;
  params: Record<string, string>;
  matchedRoute?: RouteConfig;
  upstream?: UpstreamServer;
  response?: GatewayResponse;
  attributes: Record<string, unknown>;
  error?: Error;
  terminated: boolean;
  terminateReason?: string;
}

export type PluginPhase =
  | 'request'
  | 'auth'
  | 'preRouting'
  | 'routing'
  | 'postRouting'
  | 'preForward'
  | 'forward'
  | 'postForward'
  | 'response'
  | 'error';

export interface PluginResult {
  terminate?: boolean;
  reason?: string;
  response?: Partial<GatewayResponse>;
  data?: unknown;
}

export type PluginHandler = (
  ctx: RequestContext
) => Promise<PluginResult | void> | PluginResult | void;

export interface Plugin<T = unknown> {
  name: string;
  version?: string;
  description?: string;
  phase: PluginPhase | PluginPhase[];
  priority?: number;
  enabled?: boolean;
  config?: T;
  handler: PluginHandler;
  onError?: (error: Error, ctx: RequestContext) => void | Promise<void>;
}

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'DELETE'
  | 'PATCH'
  | 'HEAD'
  | 'OPTIONS'
  | '*';

export interface UpstreamServer {
  host: string;
  port: number;
  protocol?: 'http' | 'https';
  weight?: number;
  healthy?: boolean;
  maxConnections?: number;
  currentConnections?: number;
}

export interface RouteConfig {
  id: string;
  path: string;
  methods: HttpMethod[];
  priority?: number;
  upstreamId: string;
  stripPrefix?: string;
  rewritePath?: string;
  timeout?: number;
  retryCount?: number;
  plugins?: string[];
  enabled?: boolean;
  metadata?: Record<string, unknown>;
}

export interface UpstreamConfig {
  id: string;
  name: string;
  servers: UpstreamServer[];
  loadBalanceStrategy?: 'roundRobin' | 'weightedRoundRobin' | 'leastConnections' | 'ipHash' | 'random' | string;
  healthCheck?: {
    enabled: boolean;
    path: string;
    interval: number;
    timeout: number;
    healthyThreshold: number;
    unhealthyThreshold: number;
  };
  connectionPool?: {
    maxSockets?: number;
    maxFreeSockets?: number;
    timeout?: number;
    keepAlive?: boolean;
    keepAliveMsecs?: number;
  };
}

export interface GatewayResponse {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body?: Buffer | string;
  contentType?: string;
}

export interface GatewayConfig {
  port: number;
  host?: string;
  plugins: Plugin[];
  routes: RouteConfig[];
  upstreams: UpstreamConfig[];
  adminApiKey?: string;
  global?: {
    requestTimeout?: number;
    maxBodySize?: number;
    trustProxy?: boolean;
  };
}

export interface RouteMatchResult {
  route: RouteConfig;
  params: Record<string, string>;
  specificity: number;
  pathSpecificity: number;
}

export type LoadBalancerStrategy = (
  servers: UpstreamServer[],
  ctx?: RequestContext
) => UpstreamServer | null;
