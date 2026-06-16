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

    it('should isolate plugin errors and continue execution', async () => {
      const errorPlugin: Plugin = {
        name: 'error-plugin',
        phase: 'request',
        handler: () => {
          throw new Error('Plugin error');
        },
      };
      const normalPlugin: Plugin = {
        name: 'normal-plugin',
        phase: 'request',
        handler: jest.fn(),
      };

      pluginChain.registerPlugin(errorPlugin);
      pluginChain.registerPlugin(normalPlugin);

      const consoleError = jest.spyOn(console, 'error').mockImplementation();

      const result = await pluginChain.executePhase('request', mockCtx);

      expect(result.terminated).toBe(false);
      expect(normalPlugin.handler).toHaveBeenCalled();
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
    it('should execute phases in correct order', async () => {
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
});
