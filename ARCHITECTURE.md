# API 网关架构设计文档

## 1. 整体架构

### 1.1 架构分层

```
┌─────────────────────────────────────────────────────────┐
│                     HTTP Server                         │
├─────────────────────────────────────────────────────────┤
│                   Request Context                       │
├─────────────────────────────────────────────────────────┤
│  Plugin Chain  →  Router  →  LoadBalancer  →  Forwarder │
├─────────────────────────────────────────────────────────┤
│  Plugins:  auth, rateLimit, cors, logger, response...  │
└─────────────────────────────────────────────────────────┘
```

### 1.2 请求处理流水线

请求经过以下阶段，每个阶段可以插入多个插件：

```
Request → [request] → [auth] → [preRouting] → [routing] → [postRouting] 
        → [preForward] → [forward] → [postForward] → [response] → Response
                              ↓
                          [error]  (任何阶段出错时执行)
```

---

## 2. 插件链机制设计

### 2.1 核心设计

**文件**: [PluginChain.ts](file:///d:/trae-bz/TraeProjects/4/src/core/PluginChain.ts)

### 2.2 按序处理机制

插件链通过以下方式确保按序执行：

1. **阶段有序数组**: `phaseOrder` 定义了固定的执行顺序
2. **优先级排序**: 同一阶段内的插件按 `priority` 降序排列
3. **顺序遍历**: 同步遍历执行，确保前一个插件完成后才执行下一个

```typescript
// 核心代码片段
private phaseOrder: PluginPhase[] = [
  'request', 'auth', 'preRouting', 'routing', 'postRouting',
  'preForward', 'forward', 'postForward', 'response', 'error'
];

// 注册时按优先级排序
phasePlugins.sort((a, b) => (b.priority || 0) - (a.priority || 0));
```

### 2.3 提前终止机制

插件可以通过返回 `{ terminate: true }` 来终止整个请求处理管线：

```typescript
if (result && result.terminate) {
  ctx.terminated = true;
  ctx.terminateReason = result.reason;
  
  if (result.response) {
    // 可以设置响应内容
    Object.assign(ctx.response, result.response);
  }
  
  return { terminated: true };
}
```

**执行流程**:
1. 插件返回 `terminate: true`
2. 设置 `ctx.terminated = true`
3. 后续插件在执行前检查 `ctx.terminated`，如果已终止则跳过
4. 整个管线直接跳到响应阶段

**示例 - 认证失败提前终止**:
```typescript
createAuthPlugin({
  type: 'apiKey',
  apiKeys: ['valid-key'],
  handler: (ctx) => {
    if (!isValid(ctx)) {
      return {
        terminate: true,
        reason: 'Invalid API key',
        response: { statusCode: 401, body: 'Unauthorized' }
      };
    }
  }
});
```

### 2.4 异常隔离机制

每个插件执行都包裹在独立的 try-catch 中，确保单个插件异常不会影响整个流水线：

```typescript
try {
  const result = await this.safeExecute(plugin, ctx);
  // 正常处理...
} catch (error) {
  // 1. 调用插件自己的 onError 处理器
  if (plugin.onError) {
    await plugin.onError(err, ctx);
  }
  
  // 2. 记录错误日志
  console.error(`Plugin ${plugin.name} threw an error (isolated):`, err);
  
  // 3. 触发 error 阶段插件
  const errorPhaseResult = await this.executePhase('error', { ...ctx, error: err });
  
  // 4. 继续执行下一个插件（除非 error 阶段要求终止）
  if (!errorPhaseResult.terminated) {
    continue;
  }
}
```

**关键特性**:
- ✅ 插件异常不会传播到调用链
- ✅ 错误插件的后续插件继续执行
- ✅ 提供 `onError` 钩子让插件自己处理错误
- ✅ 触发 `error` 阶段的插件链进行统一错误处理
- ✅ 每个插件有独立的超时保护（默认5秒）

### 2.5 超时保护

```typescript
private async safeExecute(plugin: Plugin, ctx: RequestContext): Promise<PluginResult | void> {
  return new Promise((resolve, reject) => {
    const timeout = (plugin.config?.timeout as number) || 5000;
    const timer = setTimeout(() => {
      reject(new Error(`Plugin ${plugin.name} timed out after ${timeout}ms`));
    }, timeout);
    
    // 执行插件逻辑...
  });
}
```

---

## 3. 路由匹配设计

**文件**: [Router.ts](file:///d:/trae-bz/TraeProjects/4/src/core/Router.ts)

### 3.1 Trie 树结构

使用前缀树（Trie）实现高效路由匹配：

```
                    [root]
                   /      \
                [api]    [static]
               /    \         \
            [v1]    [v2]      [**]
           /    \
        [users]  [orders]
        /    \
      [:id]  [me]
      /
    [posts]
```

**节点类型**:
- `children`: 静态路径段（如 `api`, `users`）
- `paramChild`: 参数路径（如 `:id`）
- `wildcardChild`: 单段通配（如 `*`）
- `catchAllChild`: 多段通配（如 `**`）

### 3.2 路径匹配规则

| 模式 | 描述 | 示例 | 匹配 |
|------|------|------|------|
| `/static` | 静态路径 | `/static` | ✅ `/static` |
| `/users/:id` | 命名参数 | `/users/123` | ✅ `{ id: '123' }` |
| `/api/*/users` | 单段通配 | `/api/v1/users` | ✅ |
| `/static/**` | 多段通配 | `/static/css/main.css` | ✅ `{ '**': 'css/main.css' }` |
| `/api/**` | 根级通配 | `/api/v1/users/123` | ✅ |

### 3.3 最具体匹配优先算法

当多条规则匹配时，通过 `specificity` 分值选择最具体的路由：

```typescript
private calculateSpecificity(route: RouteConfig, params: Record<string, string>): number {
  let specificity = (route.priority || 0) * 1000;
  
  for (const segment of segments) {
    if (segment.startsWith('**')) {
      specificity += 1;          // 多段通配: 1分
    } else if (segment.startsWith('*')) {
      specificity += 10;         // 单段通配: 10分
    } else if (segment.startsWith(':')) {
      specificity += 100;        // 参数路径: 100分
    } else {
      specificity += 1000;       // 静态路径: 1000分
    }
  }
  
  specificity += segments.length * 10;  // 路径更长的优先
  
  return specificity;
}
```

**匹配优先级**:
```
静态路径 > 参数路径 > 单段通配 > 多段通配
```

**示例**:
```
路由1: /users/me       (specificity = 1000*1 + 10*2 = 1020)
路由2: /users/:id      (specificity = 100*1 + 10*2 = 120)
请求:  /users/me → 匹配路由1
```

### 3.4 性能优化

1. **LRU 缓存**: 最近 1000 次匹配结果缓存
2. **惰性求值**: 只收集所有匹配后才排序
3. **提前终止**: 找到精确匹配时可提前返回

---

## 4. 上游连接池与负载均衡

**文件**: [LoadBalancer.ts](file:///d:/trae-bz/TraeProjects/4/src/core/LoadBalancer.ts)

### 4.1 连接池复用

使用 Node.js 内置的 `http.Agent` 和 `https.Agent` 实现连接复用：

```typescript
this.httpAgent = new http.Agent({
  keepAlive: true,           // 启用长连接
  keepAliveMsecs: 30000,     // 空闲连接保持30秒
  maxSockets: 100,           // 最大并发连接数
  maxFreeSockets: 10,        // 最大空闲连接数
  timeout: 60000,            // 连接超时
});
```

**工作原理**:
1. Agent 维护一个连接池，按 `host:port` 分组
2. 当有新请求时，先检查是否有空闲连接
3. 如果有空闲连接，复用它；否则创建新连接
4. 请求完成后，连接放回池中等待复用
5. 空闲超时后自动关闭连接

**性能优势**:
- 减少 TCP 握手开销（每次握手约 1.5 RTT）
- 减少 TLS 握手开销（HTTPS 额外 2 RTT）
- 减少服务器端连接压力
- 支持 HTTP/1.1 pipeline

### 4.2 负载均衡策略

| 策略 | 描述 | 适用场景 |
|------|------|----------|
| `roundRobin` | 轮询 | 服务器性能相近 |
| `weightedRoundRobin` | 加权轮询 | 服务器性能有差异 |
| `leastConnections` | 最少连接 | 请求处理时间差异大 |
| `ipHash` | IP 哈希 | 需要会话保持 |
| `random` | 随机 | 简单场景 |

#### 加权轮询算法实现

```typescript
private weightedRoundRobin(servers: UpstreamServer[]): UpstreamServer | null {
  const weights = servers.map(s => s.weight || 1);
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
      return servers[state.index];
    }
  }
}
```

**示例 - 权重 3:1**:
```
轮次:  1  2  3  4  5  6  7  8
权重:  3  2  1  3  2  1  3  2
选中:  S1 S1 S2 S1 S1 S2 S1 S1
```

### 4.3 健康检查

```typescript
private startHealthCheck(config: UpstreamConfig): void {
  const timer = setInterval(async () => {
    for (const server of config.servers) {
      const response = await fetch(`${protocol}://${host}:${port}${path}`, {
        signal: AbortSignal.timeout(timeout)
      });
      
      this.updateServerHealth(server, response.ok, 
        healthyThreshold, unhealthyThreshold);
    }
  }, interval);
}
```

**状态转换**:
- 连续 N 次成功 → 标记为健康
- 连续 N 次失败 → 标记为不健康
- 不健康的服务器不会被选中

### 4.4 连接跟踪

```typescript
incrementConnections(server: UpstreamServer): void {
  server.currentConnections = (server.currentConnections || 0) + 1;
}

decrementConnections(server: UpstreamServer): void {
  server.currentConnections = Math.max(0, (server.currentConnections || 0) - 1);
}
```

用于 `leastConnections` 策略和监控统计。

---

## 5. 请求/响应改写

**文件**: [Forwarder.ts](file:///d:/trae-bz/TraeProjects/4/src/core/Forwarder.ts)

### 5.1 请求改写

支持以下改写规则：

| 类型 | 描述 |
|------|------|
| `addHeader` | 添加头（不存在时） |
| `setHeader` | 设置头（覆盖） |
| `removeHeader` | 删除头 |
| `rewritePath` | 重写路径 |
| `stripPrefix` | 移除路径前缀 |

```typescript
// 示例
forwarder.addRequestRewrite('route-1', [
  { type: 'setHeader', key: 'X-Gateway-Id', value: 'gateway-01' },
  { type: 'addHeader', key: 'X-Forwarded-Proto', value: 'http' },
  { type: 'removeHeader', key: 'Authorization' },
]);
```

### 5.2 响应改写

```typescript
forwarder.addResponseRewrite('route-1', [
  { type: 'removeHeader', key: 'X-Powered-By' },
  { type: 'addHeader', key: 'X-Gateway-Version', value: '1.0.0' },
  { type: 'rewriteBody', pattern: 'old-api', replacement: 'new-api' },
]);
```

### 5.3 重试机制

```typescript
private async forwardWithRetry(ctx, server, maxRetries) {
  let attempts = 0;
  while (attempts <= maxRetries) {
    try {
      return await this.doForward(ctx, server);
    } catch (error) {
      if (this.isRetryableError(error) && attempts < maxRetries) {
        await this.delay(100 * attempts);  // 指数退避
        attempts++;
        continue;
      }
      throw error;
    }
  }
}
```

**可重试错误**:
- `ECONNREFUSED` - 连接被拒绝
- `ECONNRESET` - 连接重置
- `ETIMEDOUT` - 连接超时
- `EHOSTUNREACH` - 主机不可达
- `EPIPE` - 管道破裂

---

## 6. 核心插件

### 6.1 认证插件 ([auth.ts](file:///d:/trae-bz/TraeProjects/4/src/plugins/auth.ts))

支持多种认证方式：
- **API Key**: `X-API-Key` 头验证
- **JWT**: Bearer Token 验证（自定义验证函数）
- **Basic Auth**: 基础认证
- **Custom**: 完全自定义验证逻辑

### 6.2 限流插件 ([rateLimit.ts](file:///d:/trae-bz/TraeProjects/4/src/plugins/rateLimit.ts))

- 基于滑动窗口算法
- 支持自定义 key 生成器（按 IP、用户等）
- 可配置限流阈值和时间窗口
- 可选返回限流头信息

### 6.3 CORS 插件 ([cors.ts](file:///d:/trae-bz/TraeProjects/4/src/plugins/cors.ts))

- 支持多域名配置
- 支持预检请求（OPTIONS）
- 可配置允许的方法、头信息

### 6.4 日志插件 ([logger.ts](file:///d:/trae-bz/TraeProjects/4/src/plugins/logger.ts))

- 记录请求和响应
- 可选记录头和 body
- 自动脱敏敏感信息
- 包含请求 ID、耗时等元数据

---

## 7. 动态配置管理

**文件**: [ConfigManager.ts](file:///d:/trae-bz/TraeProjects/4/src/config/ConfigManager.ts)

### 7.1 配置热重载

```typescript
watchConfig(): void {
  this.watcher = fs.watch(path.dirname(this.configPath), async (event, filename) => {
    if (filename === path.basename(this.configPath) && event === 'change') {
      await this.reloadConfig();
    }
  });
}

async reloadConfig(): Promise<void> {
  // 1. 清除现有路由和上游
  // 2. 重新加载配置文件
  // 3. 重新注册路由和上游
  // 4. 清空路由缓存
}
```

### 7.2 运行时 API

```typescript
// 路由管理
gateway.addRoute(route);
gateway.removeRoute(routeId);
gateway.updateRoute(route);

// 上游管理
gateway.addUpstream(upstream);
gateway.removeUpstream(upstreamId);
gateway.updateUpstream(upstream);

// 插件管理
gateway.use(plugin);
```

---

## 8. 错误处理机制

### 8.1 错误层级

```
1. 插件级错误
   └→ 被 PluginChain try-catch 捕获
   └→ 调用插件 onError 钩子
   └→ 触发 error 阶段插件
   └→ 继续执行后续插件

2. 转发级错误
   └→ 被 ForwardPlugin 捕获
   └→ 返回 502 Bad Gateway
   └→ 终止管线

3. 全局未处理错误
   └→ 被 Gateway.handleRequest try-catch 捕获
   └→ 返回 500 Internal Server Error
```

### 8.2 错误上下文

每个错误都关联到请求上下文：
```typescript
ctx.error = error;
ctx.terminated = true;
ctx.terminateReason = `Error: ${error.message}`;
```

---

## 9. 性能监控

### 9.1 内置指标

- 请求计数
- 错误计数
- 平均响应时间
- 各阶段耗时
- 上游连接数

### 9.2 统计接口

```typescript
gateway.getStats();
// 返回:
{
  isRunning: true,
  port: 3000,
  routesCount: 10,
  upstreams: { ... },
  plugins: [ ... ]
}
```

---

## 10. 扩展点

### 10.1 自定义插件

```typescript
const myPlugin: Plugin = {
  name: 'my-plugin',
  version: '1.0.0',
  phase: 'preForward',
  priority: 500,
  handler: async (ctx) => {
    // 自定义逻辑
    if (shouldTerminate) {
      return { terminate: true, response: { ... } };
    }
  },
  onError: (error, ctx) => {
    // 错误处理
  }
};

gateway.use(myPlugin);
```

### 10.2 自定义负载均衡策略

```typescript
loadBalancer.registerStrategy('custom', (servers, ctx) => {
  // 自定义选择逻辑
  return servers[Math.floor(Math.random() * servers.length)];
});
```

---

## 11. 目录结构

```
src/
├── types/
│   └── index.ts              # 类型定义
├── core/
│   ├── Gateway.ts            # 网关核心
│   ├── PluginChain.ts        # 插件链
│   ├── Router.ts             # 路由匹配
│   ├── LoadBalancer.ts       # 负载均衡
│   ├── Forwarder.ts          # 请求转发
│   └── index.ts
├── plugins/
│   ├── auth.ts               # 认证插件
│   ├── rateLimit.ts          # 限流插件
│   ├── cors.ts               # CORS 插件
│   ├── logger.ts             # 日志插件
│   ├── routing.ts            # 路由插件
│   ├── forward.ts            # 转发插件
│   ├── response.ts           # 响应插件
│   └── index.ts
├── config/
│   └── ConfigManager.ts      # 配置管理
├── server.ts                 # 入口文件
└── index.ts                  # 导出入口
tests/
├── PluginChain.test.ts
├── Router.test.ts
├── LoadBalancer.test.ts
└── helpers.ts
examples/
├── config.json
└── custom-plugin.ts
```
