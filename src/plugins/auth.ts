import { Plugin, RequestContext } from '../types';

export interface AuthPluginConfig {
  type: 'apiKey' | 'jwt' | 'basic' | 'custom';
  headerName?: string;
  apiKeys?: string[];
  validateToken?: (token: string, ctx: RequestContext) => Promise<boolean> | boolean;
  realm?: string;
  excludePaths?: string[];
}

export function createAuthPlugin(config: AuthPluginConfig): Plugin<AuthPluginConfig> {
  return {
    name: 'auth',
    version: '1.0.0',
    description: 'Authentication plugin supporting API key, JWT, and Basic auth',
    phase: 'auth',
    priority: 900,
    enabled: true,
    config,
    handler: async (ctx: RequestContext) => {
      if (config.excludePaths?.includes(ctx.path)) {
        return;
      }

      const isAuthenticated = await authenticate(ctx, config);

      if (!isAuthenticated) {
        return {
          terminate: true,
          reason: 'Authentication failed',
          response: {
            statusCode: 401,
            headers: {
              'Content-Type': 'application/json',
              'WWW-Authenticate': config.realm || 'Gateway',
            },
            body: JSON.stringify({
              error: 'Unauthorized',
              message: 'Authentication required',
            }),
          },
        };
      }
    },
  };
}

async function authenticate(
  ctx: RequestContext,
  config: AuthPluginConfig
): Promise<boolean> {
  switch (config.type) {
    case 'apiKey':
      return authenticateApiKey(ctx, config);
    case 'jwt':
      return authenticateJwt(ctx, config);
    case 'basic':
      return authenticateBasic(ctx, config);
    case 'custom':
      if (config.validateToken) {
        const token = extractToken(ctx, config.headerName || 'Authorization');
        return config.validateToken(token, ctx);
      }
      return false;
    default:
      return false;
  }
}

function authenticateApiKey(ctx: RequestContext, config: AuthPluginConfig): boolean {
  const headerName = config.headerName || 'X-API-Key';
  const apiKey = ctx.headers[headerName.toLowerCase()] as string;

  if (!apiKey) return false;
  if (!config.apiKeys?.length) return false;

  return config.apiKeys.includes(apiKey);
}

async function authenticateJwt(
  ctx: RequestContext,
  config: AuthPluginConfig
): Promise<boolean> {
  const token = extractToken(ctx, config.headerName || 'Authorization');

  if (!token) return false;
  if (!config.validateToken) return false;

  return config.validateToken(token, ctx);
}

async function authenticateBasic(ctx: RequestContext, config: AuthPluginConfig): Promise<boolean> {
  const authHeader = ctx.headers['authorization'] as string;

  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return false;
  }

  const encoded = authHeader.slice(6);
  const decoded = Buffer.from(encoded, 'base64').toString();
  const [username, password] = decoded.split(':');

  if (!config.validateToken) return false;
  return config.validateToken(JSON.stringify({ username, password }), ctx);
}

function extractToken(ctx: RequestContext, headerName: string): string {
  const header = ctx.headers[headerName.toLowerCase()] as string;

  if (!header) return '';

  if (header.startsWith('Bearer ')) {
    return header.slice(7);
  }

  return header;
}
