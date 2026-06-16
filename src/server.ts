import { Gateway } from './core/Gateway';
import {
  createAuthPlugin,
  createRateLimitPlugin,
  createCorsPlugin,
} from './plugins';
import { ConfigManager, GatewayConfigFile } from './config/ConfigManager';

async function main() {
  const config: GatewayConfigFile = {
    port: 3000,
    host: '0.0.0.0',
    global: {
      requestTimeout: 30000,
      maxBodySize: 1024 * 1024,
    },
    upstreams: [
      {
        id: 'service-a',
        name: 'Service A',
        loadBalanceStrategy: 'roundRobin',
        servers: [
          { host: 'localhost', port: 8081, protocol: 'http', weight: 3 },
          { host: 'localhost', port: 8082, protocol: 'http', weight: 2 },
        ],
        healthCheck: {
          enabled: false,
          path: '/health',
          interval: 5000,
          timeout: 3000,
          healthyThreshold: 3,
          unhealthyThreshold: 3,
        },
      },
      {
        id: 'service-b',
        name: 'Service B',
        loadBalanceStrategy: 'leastConnections',
        servers: [
          { host: 'localhost', port: 8083, protocol: 'http' },
        ],
      },
    ],
    routes: [
      {
        id: 'route-1',
        path: '/api/v1/users/:id',
        methods: ['GET', 'PUT', 'DELETE'],
        priority: 10,
        upstreamId: 'service-a',
        timeout: 10000,
        retryCount: 2,
      },
      {
        id: 'route-2',
        path: '/api/v1/users',
        methods: ['GET', 'POST'],
        priority: 5,
        upstreamId: 'service-a',
        timeout: 10000,
      },
      {
        id: 'route-3',
        path: '/api/v1/orders/*',
        methods: ['*'],
        priority: 1,
        upstreamId: 'service-b',
        stripPrefix: '/api/v1/orders',
      },
      {
        id: 'route-4',
        path: '/static/**',
        methods: ['GET'],
        priority: 0,
        upstreamId: 'service-b',
      },
    ],
  };

  const gateway = new Gateway({
    port: config.port,
    host: config.host,
    global: config.global,
    routes: config.routes,
    upstreams: config.upstreams,
    plugins: [
      createCorsPlugin({
        origin: '*',
        credentials: true,
      }),
      createRateLimitPlugin({
        limit: 100,
        windowMs: 60000,
        includeHeaders: true,
      }),
      createAuthPlugin({
        type: 'apiKey',
        headerName: 'X-API-Key',
        apiKeys: ['test-key-123'],
        excludePaths: ['/health', '/api/v1/public'],
      }),
    ],
  });

  const configManager = new ConfigManager(gateway);

  const forwarder = gateway.getForwarder();
  forwarder.addRequestRewrite('route-1', [
    { type: 'setHeader', key: 'X-Gateway-Id', value: 'gateway-01' },
    { type: 'addHeader', key: 'X-Forwarded-Proto', value: 'http' },
  ]);

  forwarder.addResponseRewrite('route-1', [
    { type: 'removeHeader', key: 'X-Powered-By' },
    { type: 'addHeader', key: 'X-Gateway-Version', value: '1.0.0' },
  ]);

  process.on('SIGINT', async () => {
    console.log('\n[Server] Shutting down...');
    configManager.stopWatching();
    await gateway.stop();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.log('\n[Server] Shutting down...');
    configManager.stopWatching();
    await gateway.stop();
    process.exit(0);
  });

  await gateway.start();

  console.log('\n=== Gateway Configuration ===');
  console.log(JSON.stringify(gateway.getStats(), null, 2));
}

main().catch((error) => {
  console.error('[Server] Failed to start:', error);
  process.exit(1);
});
