import { Plugin, PluginPhase, RequestContext, PluginResult } from '../types';

export class PluginChain {
  private plugins: Map<PluginPhase, Plugin[]> = new Map();
  private pipelinePhases: PluginPhase[] = [
    'request',
    'auth',
    'preRouting',
    'routing',
    'postRouting',
    'preForward',
    'forward',
    'postForward',
    'response',
  ];

  constructor(plugins: Plugin[] = []) {
    this.registerPlugins(plugins);
  }

  registerPlugins(plugins: Plugin[]): void {
    for (const plugin of plugins) {
      this.registerPlugin(plugin);
    }
  }

  registerPlugin(plugin: Plugin): void {
    if (plugin.enabled === false) return;

    const phases = Array.isArray(plugin.phase) ? plugin.phase : [plugin.phase];
    for (const phase of phases) {
      if (!this.plugins.has(phase)) {
        this.plugins.set(phase, []);
      }
      const phasePlugins = this.plugins.get(phase)!;
      phasePlugins.push(plugin);
      phasePlugins.sort((a, b) => (b.priority || 0) - (a.priority || 0));
    }
  }

  unregisterPlugin(pluginName: string): void {
    for (const [phase, plugins] of this.plugins) {
      const index = plugins.findIndex((p) => p.name === pluginName);
      if (index !== -1) {
        plugins.splice(index, 1);
      }
    }
  }

  getPluginsByPhase(phase: PluginPhase): Plugin[] {
    return this.plugins.get(phase) || [];
  }

  getAllPhases(): PluginPhase[] {
    return [...this.pipelinePhases, 'error'];
  }

  async executePhase(
    phase: PluginPhase,
    ctx: RequestContext
  ): Promise<{ terminated: boolean; error?: Error }> {
    const plugins = this.getPluginsByPhase(phase);

    for (const plugin of plugins) {
      if (ctx.terminated) {
        break;
      }

      if (plugin.enabled === false) {
        continue;
      }

      ctx.attributes['currentPhase'] = phase;

      try {
        const result = await this.safeExecute(plugin, ctx);

        if (result && result.terminate) {
          ctx.terminated = true;
          ctx.terminateReason = result.reason || `Plugin ${plugin.name} terminated the request`;

          if (result.response) {
            if (!ctx.response) {
              ctx.response = {
                statusCode: 200,
                headers: {},
              };
            }
            Object.assign(ctx.response, result.response);
          }

          return { terminated: true };
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));

        if (plugin.onError) {
          try {
            await plugin.onError(err, ctx);
          } catch (onErrorErr) {
            console.error(
              `[PluginChain] Error in plugin ${plugin.name} onError handler:`,
              onErrorErr
            );
          }
        }

        console.error(
          `[PluginChain] Plugin ${plugin.name} in phase ${phase} threw an error (isolated):`,
          err
        );

        ctx.error = err;
        ctx.terminated = true;

        if (phase === 'error') {
          continue;
        }

        await this.runErrorPhase(ctx, err);

        return { terminated: true, error: err };
      }
    }

    return { terminated: ctx.terminated };
  }

  private async runErrorPhase(ctx: RequestContext, err: Error): Promise<void> {
    ctx.attributes['currentPhase'] = 'error';
    ctx.error = err;

    const errorPlugins = this.getPluginsByPhase('error');

    for (const plugin of errorPlugins) {
      if (plugin.enabled === false) {
        continue;
      }

      try {
        const result = await this.safeExecute(plugin, ctx);

        if (result && result.response) {
          if (!ctx.response) {
            ctx.response = {
              statusCode: 500,
              headers: {},
            };
          }
          Object.assign(ctx.response, result.response);
        }

        if (result && result.terminate) {
          ctx.terminated = true;
          ctx.terminateReason = result.reason || `Error handler ${plugin.name} terminated`;
          break;
        }
      } catch (nestedError) {
        const nestedErr = nestedError instanceof Error ? nestedError : new Error(String(nestedError));
        console.error(
          `[PluginChain] Error plugin ${plugin.name} itself threw (suppressed):`,
          nestedErr
        );
      }
    }
  }

  async executePipeline(ctx: RequestContext): Promise<RequestContext> {
    for (const phase of this.pipelinePhases) {
      if (ctx.terminated) {
        break;
      }

      const result = await this.executePhase(phase, ctx);

      if (result.terminated) {
        break;
      }
    }

    return ctx;
  }

  private async safeExecute(
    plugin: Plugin,
    ctx: RequestContext
  ): Promise<PluginResult | void> {
    return new Promise((resolve, reject) => {
      const config = plugin.config as Record<string, unknown> | undefined;
      const timeout = (config?.timeout as number) || 5000;
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`Plugin ${plugin.name} timed out after ${timeout}ms`));
      }, timeout);

      Promise.resolve()
        .then(() => plugin.handler(ctx))
        .then((result) => {
          if (!timedOut) {
            clearTimeout(timer);
            resolve(result);
          }
        })
        .catch((err) => {
          if (!timedOut) {
            clearTimeout(timer);
            reject(err);
          }
        });
    });
  }

  clear(): void {
    this.plugins.clear();
  }

  listPlugins(): { phase: PluginPhase; plugins: string[] }[] {
    return this.getAllPhases().map((phase) => ({
      phase,
      plugins: this.getPluginsByPhase(phase).map((p) => p.name),
    }));
  }

  findPlugin(name: string): Plugin | undefined {
    for (const phase of this.getAllPhases()) {
      const plugins = this.getPluginsByPhase(phase);
      const found = plugins.find((p) => p.name === name);
      if (found) return found;
    }
    return undefined;
  }

  setPluginEnabled(name: string, enabled: boolean): boolean {
    const plugin = this.findPlugin(name);
    if (!plugin) return false;
    plugin.enabled = enabled;
    return true;
  }
}
