import { Plugin, RequestContext } from '../types';

export interface CorsPluginConfig {
  origin?: string | string[] | ((origin: string) => boolean);
  methods?: string[];
  allowedHeaders?: string[];
  exposedHeaders?: string[];
  credentials?: boolean;
  maxAge?: number;
  preflightContinue?: boolean;
  optionsSuccessStatus?: number;
}

export function createCorsPlugin(config: CorsPluginConfig = {}): Plugin<Required<CorsPluginConfig>> {
  const defaultConfig: Required<CorsPluginConfig> = {
    origin: '*',
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: [],
    credentials: false,
    maxAge: 86400,
    preflightContinue: false,
    optionsSuccessStatus: 204,
  };

  const mergedConfig = { ...defaultConfig, ...config };

  return {
    name: 'cors',
    version: '1.0.0',
    description: 'CORS handling plugin',
    phase: 'request',
    priority: 980,
    enabled: true,
    config: mergedConfig,
    handler: (ctx: RequestContext) => {
      const requestOrigin = ctx.headers['origin'] as string;
      const origin = resolveOrigin(mergedConfig.origin, requestOrigin);

      if (ctx.method === 'OPTIONS') {
        return handlePreflight(ctx, mergedConfig, origin);
      }

      if (origin) {
        setCorsHeaders(ctx, mergedConfig, origin);
      }
    },
  };
}

function resolveOrigin(
  originConfig: string | string[] | ((origin: string) => boolean),
  requestOrigin: string | undefined
): string | null {
  if (!requestOrigin) return null;

  if (typeof originConfig === 'string') {
    if (originConfig === '*') return '*';
    if (originConfig === requestOrigin) return originConfig;
  }

  if (Array.isArray(originConfig)) {
    if (originConfig.includes(requestOrigin)) {
      return requestOrigin;
    }
    if (originConfig.includes('*')) {
      return '*';
    }
  }

  if (typeof originConfig === 'function') {
    if (originConfig(requestOrigin)) {
      return requestOrigin;
    }
  }

  return null;
}

function handlePreflight(
  ctx: RequestContext,
  config: Required<CorsPluginConfig>,
  origin: string | null
) {
  if (!origin) {
    return;
  }

  const responseHeaders: Record<string, string | string[]> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': config.methods.join(', '),
  };

  if (config.credentials) {
    responseHeaders['Access-Control-Allow-Credentials'] = 'true';
  }

  const requestHeaders = ctx.headers['access-control-request-headers'] as string;
  if (requestHeaders) {
    responseHeaders['Access-Control-Allow-Headers'] = requestHeaders;
  } else if (config.allowedHeaders.length > 0) {
    responseHeaders['Access-Control-Allow-Headers'] = config.allowedHeaders.join(', ');
  }

  if (config.exposedHeaders.length > 0) {
    responseHeaders['Access-Control-Expose-Headers'] = config.exposedHeaders.join(', ');
  }

  if (config.maxAge) {
    responseHeaders['Access-Control-Max-Age'] = String(config.maxAge);
  }

  if (config.preflightContinue) {
    ctx.attributes['corsHeaders'] = responseHeaders;
    return;
  }

  return {
    terminate: true,
    reason: 'CORS preflight',
    response: {
      statusCode: config.optionsSuccessStatus,
      headers: responseHeaders,
    },
  };
}

function setCorsHeaders(
  ctx: RequestContext,
  config: Required<CorsPluginConfig>,
  origin: string
): void {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
  };

  if (config.credentials) {
    headers['Access-Control-Allow-Credentials'] = 'true';
  }

  if (config.exposedHeaders.length > 0) {
    headers['Access-Control-Expose-Headers'] = config.exposedHeaders.join(', ');
  }

  ctx.attributes['corsHeaders'] = headers;
}
