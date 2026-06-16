import { PluginChain } from '../src/core/PluginChain';
import { Plugin, RequestContext } from '../src/types';
import { createMock } from './helpers';

describe('PluginChain', () => {
  let pluginChain: PluginChain;
  let mockCtx: RequestContext;

  beforeEach(() => {
    pluginChain = new PluginChain();
    mockCtx = createMock();
  });

  describe('registerPlugin', () => {
    it('should register a plugin in the correct phase', () => {
      const plugin: Plugin = {
        name: 'test-plugin',
        phase: 'auth',
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(plugin);

      const plugins = pluginChain.getPluginsByPhase('auth');
      expect(plugins).toHaveLength(1);
      expect(plugins[0].name).toBe('test-plugin');
    });

    it('should not register disabled plugins', () => {
      const plugin: Plugin = {
        name: 'disabled-plugin',
        phase: 'auth',
        enabled: false,
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(plugin);

      const plugins = pluginChain.getPluginsByPhase('auth');
      expect(plugins).toHaveLength(0);
    });

    it('should sort plugins by priority in descending order', () => {
      const plugin1: Plugin = {
        name: 'low-priority',
        phase: 'auth',
        priority: 10,
        handler: jest.fn(),
      };
      const plugin2: Plugin = {
        name: 'high-priority',
        phase: 'auth',
        priority: 100,
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(plugin1);
      pluginChain.registerPlugin(plugin2);

      const plugins = pluginChain.getPluginsByPhase('auth');
      expect(plugins[0].name).toBe('high-priority');
      expect(plugins[1].name).toBe('low-priority');
    });
  });

  describe('phase awareness', () => {
    it('should set currentPhase on context for each plugin', async () => {
      const observedPhases: string[] = [];

      pluginChain.registerPlugin({
        name: 'observer',
        phase: ['request', 'auth', 'response'],
        handler: (ctx) => {
          observedPhases.push(ctx.attributes['currentPhase'] as string);
        },
      });

      await pluginChain.executePipeline(mockCtx);

      expect(observedPhases).toEqual(['request', 'auth', 'response']);
    });

    it('should set currentPhase to error when error plugins run', async () => {
      let observedErrorPhase: string | undefined;

      pluginChain.registerPlugin({
        name: 'fail',
        phase: 'request',
        handler: () => {
          throw new Error('boom');
        },
      });

      pluginChain.registerPlugin({
        name: 'error-observer',
        phase: 'error',
        handler: (ctx) => {
          observedErrorPhase = ctx.attributes['currentPhase'] as string;
        },
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      await pluginChain.executePipeline(mockCtx);
      consoleError.mockRestore();

      expect(observedErrorPhase).toBe('error');
    });
  });

  describe('executePhase', () => {
    it('should execute plugins in order', async () => {
      const executionOrder: string[] = [];

      const plugin1: Plugin = {
        name: 'plugin-1',
        phase: 'request',
        priority: 100,
        handler: () => {
          executionOrder.push('plugin-1');
        },
      };
      const plugin2: Plugin = {
        name: 'plugin-2',
        phase: 'request',
        priority: 50,
        handler: () => {
          executionOrder.push('plugin-2');
        },
      };

      pluginChain.registerPlugin(plugin1);
      pluginChain.registerPlugin(plugin2);

      await pluginChain.executePhase('request', mockCtx);

      expect(executionOrder).toEqual(['plugin-1', 'plugin-2']);
    });

    it('should terminate pipeline when plugin returns terminate: true', async () => {
      const plugin1: Plugin = {
        name: 'terminating-plugin',
        phase: 'auth',
        handler: () => ({
          terminate: true,
          reason: 'Unauthorized',
          response: { statusCode: 401, headers: {} },
        }),
      };
      const plugin2: Plugin = {
        name: 'never-called',
        phase: 'auth',
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(plugin1);
      pluginChain.registerPlugin(plugin2);

      const result = await pluginChain.executePhase('auth', mockCtx);

      expect(result.terminated).toBe(true);
      expect(mockCtx.terminated).toBe(true);
      expect(mockCtx.terminateReason).toBe('Unauthorized');
      expect(plugin2.handler).not.toHaveBeenCalled();
    });

    it('should isolate plugin errors and run error phase', async () => {
      const normalPlugin: Plugin = {
        name: 'normal-plugin',
        phase: 'request',
        priority: 50,
        handler: jest.fn(),
      };

      pluginChain.registerPlugin({
        name: 'error-plugin',
        phase: 'request',
        priority: 100,
        handler: () => {
          throw new Error('Plugin error');
        },
      });
      pluginChain.registerPlugin(normalPlugin);

      const consoleError = jest.spyOn(console, 'error').mockImplementation();

      const result = await pluginChain.executePhase('request', mockCtx);

      expect(result.terminated).toBe(true);
      expect(result.error).toBeDefined();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Plugin error-plugin in phase request threw an error'),
        expect.any(Error)
      );

      consoleError.mockRestore();
    });

    it('should call plugin onError handler when plugin throws', async () => {
      const onError = jest.fn();
      const errorPlugin: Plugin = {
        name: 'error-plugin',
        phase: 'request',
        handler: () => {
          throw new Error('Test error');
        },
        onError,
      };

      pluginChain.registerPlugin(errorPlugin);
      const consoleError = jest.spyOn(console, 'error').mockImplementation();

      await pluginChain.executePhase('request', mockCtx);

      expect(onError).toHaveBeenCalledWith(expect.any(Error), mockCtx);

      consoleError.mockRestore();
    });

    it('should timeout slow plugins', async () => {
      const slowPlugin: Plugin = {
        name: 'slow-plugin',
        phase: 'request',
        config: { timeout: 50 },
        handler: async () => {
          await new Promise((resolve) => setTimeout(resolve, 200));
        },
      };

      pluginChain.registerPlugin(slowPlugin);
      const consoleError = jest.spyOn(console, 'error').mockImplementation();

      const startTime = Date.now();
      await pluginChain.executePhase('request', mockCtx);
      const duration = Date.now() - startTime;

      expect(duration).toBeLessThan(100);
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('Plugin slow-plugin'),
        expect.any(Error)
      );
      expect(consoleError.mock.calls[0][1].message).toContain('timed out');

      consoleError.mockRestore();
    });
  });

  describe('executePipeline', () => {
    it('should execute pipeline phases in correct order (without error)', async () => {
      const phaseOrder: string[] = [];

      const phases = ['request', 'auth', 'preRouting', 'routing', 'postRouting', 'preForward', 'forward', 'postForward', 'response'] as const;

      for (const phase of phases) {
        pluginChain.registerPlugin({
          name: `plugin-${phase}`,
          phase,
          handler: () => {
            phaseOrder.push(phase);
          },
        });
      }

      await pluginChain.executePipeline(mockCtx);

      expect(phaseOrder).toEqual([...phases]);
    });

    it('should NOT run error phase during normal successful request', async () => {
      let errorPluginCalled = false;

      pluginChain.registerPlugin({
        name: 'normal-plugin',
        phase: 'request',
        handler: () => {},
      });
      pluginChain.registerPlugin({
        name: 'error-plugin',
        phase: 'error',
        handler: () => {
          errorPluginCalled = true;
        },
      });

      await pluginChain.executePipeline(mockCtx);

      expect(errorPluginCalled).toBe(false);
    });

    it('should run error phase when a plugin throws', async () => {
      let errorPluginCalled = false;

      pluginChain.registerPlugin({
        name: 'failing-plugin',
        phase: 'request',
        handler: () => {
          throw new Error('fail');
        },
      });
      pluginChain.registerPlugin({
        name: 'error-handler',
        phase: 'error',
        handler: () => {
          errorPluginCalled = true;
        },
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      await pluginChain.executePipeline(mockCtx);
      consoleError.mockRestore();

      expect(errorPluginCalled).toBe(true);
      expect(mockCtx.error).toBeDefined();
      expect(mockCtx.error?.message).toBe('fail');
    });

    it('should stop pipeline when terminated in an earlier phase', async () => {
      pluginChain.registerPlugin({
        name: 'terminate-early',
        phase: 'auth',
        handler: () => ({
          terminate: true,
          response: { statusCode: 401, headers: {} },
        }),
      });

      const laterPlugin = jest.fn();
      pluginChain.registerPlugin({
        name: 'later-plugin',
        phase: 'forward',
        handler: laterPlugin,
      });

      await pluginChain.executePipeline(mockCtx);

      expect(laterPlugin).not.toHaveBeenCalled();
      expect(mockCtx.terminated).toBe(true);
    });
  });

  describe('error phase isolation', () => {
    it('should use error plugin custom response when set', async () => {
      pluginChain.registerPlugin({
        name: 'failing-plugin',
        phase: 'request',
        handler: () => {
          throw new Error('auth failed');
        },
      });
      pluginChain.registerPlugin({
        name: 'custom-error-handler',
        phase: 'error',
        handler: () => ({
          response: {
            statusCode: 403,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Forbidden', detail: 'auth failed' }),
          },
        }),
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      await pluginChain.executePipeline(mockCtx);
      consoleError.mockRestore();

      expect(mockCtx.response).toBeDefined();
      expect(mockCtx.response?.statusCode).toBe(403);
      expect(mockCtx.response?.body).toBe(JSON.stringify({ error: 'Forbidden', detail: 'auth failed' }));
    });

    it('forward phase error should trigger error plugins and allow custom response override', async () => {
      pluginChain.registerPlugin({
        name: 'mock-forward',
        phase: 'forward',
        handler: (ctx) => {
          ctx.response = {
            statusCode: 502,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Bad Gateway' }),
          };
          throw new Error('ECONNREFUSED');
        },
      });
      pluginChain.registerPlugin({
        name: 'friendly-error',
        phase: 'error',
        priority: 100,
        handler: (ctx) => {
          if (ctx.response?.statusCode === 502) {
            ctx.response = {
              statusCode: 503,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                error: 'Service Unavailable',
                message: 'Upstream service is temporarily down',
                requestId: ctx.requestId,
              }),
            };
          }
        },
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      await pluginChain.executePipeline(mockCtx);
      consoleError.mockRestore();

      expect(mockCtx.error?.message).toBe('ECONNREFUSED');
      expect(mockCtx.response).toBeDefined();
      expect(mockCtx.response?.statusCode).toBe(503);
      const body = JSON.parse(mockCtx.response?.body as string);
      expect(body.error).toBe('Service Unavailable');
      expect(body.requestId).toBe(mockCtx.requestId);
      expect(mockCtx.terminated).toBe(true);
    });

    it('should suppress errors thrown inside error plugins', async () => {
      pluginChain.registerPlugin({
        name: 'failing-plugin',
        phase: 'request',
        handler: () => {
          throw new Error('original');
        },
      });
      pluginChain.registerPlugin({
        name: 'broken-error-handler',
        phase: 'error',
        handler: () => {
          throw new Error('error handler itself broke');
        },
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation();
      await pluginChain.executePipeline(mockCtx);
      consoleError.mockRestore();

      expect(mockCtx.error?.message).toBe('original');
      expect(mockCtx.terminated).toBe(true);
    });

    it('should not run error phase when plugin terminates normally', async () => {
      let errorPluginCalled = false;

      pluginChain.registerPlugin({
        name: 'auth-plugin',
        phase: 'auth',
        handler: () => ({
          terminate: true,
          reason: 'Unauthorized',
          response: { statusCode: 401, headers: {}, body: 'Unauthorized' },
        }),
      });
      pluginChain.registerPlugin({
        name: 'error-plugin',
        phase: 'error',
        handler: () => {
          errorPluginCalled = true;
        },
      });

      await pluginChain.executePipeline(mockCtx);

      expect(errorPluginCalled).toBe(false);
      expect(mockCtx.response?.statusCode).toBe(401);
    });
  });

  describe('unregisterPlugin', () => {
    it('should remove plugin from all phases', () => {
      const multiPhasePlugin: Plugin = {
        name: 'multi-phase',
        phase: ['request', 'response'],
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(multiPhasePlugin);
      expect(pluginChain.getPluginsByPhase('request')).toHaveLength(1);
      expect(pluginChain.getPluginsByPhase('response')).toHaveLength(1);

      pluginChain.unregisterPlugin('multi-phase');
      expect(pluginChain.getPluginsByPhase('request')).toHaveLength(0);
      expect(pluginChain.getPluginsByPhase('response')).toHaveLength(0);
    });
  });

  describe('plugin enable/disable at runtime', () => {
    it('should skip disabled plugins during execution', async () => {
      const plugin1Handler = jest.fn();
      const plugin2Handler = jest.fn();

      pluginChain.registerPlugin({
        name: 'plugin-1',
        phase: 'request',
        priority: 10,
        enabled: false,
        handler: plugin1Handler,
      });
      pluginChain.registerPlugin({
        name: 'plugin-2',
        phase: 'request',
        priority: 5,
        handler: plugin2Handler,
      });

      await pluginChain.executePhase('request', mockCtx);

      expect(plugin1Handler).not.toHaveBeenCalled();
      expect(plugin2Handler).toHaveBeenCalled();
    });

    it('should be able to toggle plugin enabled state via setPluginEnabled', async () => {
      const handler = jest.fn();
      const plugin: Plugin = {
        name: 'toggle-me',
        phase: 'request',
        handler,
      };
      pluginChain.registerPlugin(plugin);

      await pluginChain.executePhase('request', { ...mockCtx });
      expect(handler).toHaveBeenCalledTimes(1);

      const ok = pluginChain.setPluginEnabled('toggle-me', false);
      expect(ok).toBe(true);

      await pluginChain.executePhase('request', { ...mockCtx });
      expect(handler).toHaveBeenCalledTimes(1);

      pluginChain.setPluginEnabled('toggle-me', true);

      await pluginChain.executePhase('request', { ...mockCtx });
      expect(handler).toHaveBeenCalledTimes(2);
    });

    it('setPluginEnabled returns false for unknown plugin', () => {
      const ok = pluginChain.setPluginEnabled('no-such-plugin', false);
      expect(ok).toBe(false);
    });
  });
});
