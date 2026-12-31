/**
 * @module services/plugins/plugin-engine.ts
 * @description WordPress-equivalent JavaScript Event Hook & Filter Bus.
 * Supports priority-ordered async listeners with per-listener error isolation.
 *
 * Related: TASK-601, FR-PLUGIN-001
 */

import { recordPluginLog } from './plugin-diagnostics.js';

export type ActionHandler<T = unknown> = (payload: T) => void | Promise<void>;
export type FilterHandler<T = unknown, C = unknown> = (value: T, context?: C) => T | Promise<T>;

interface RegisteredListener<F> {
  pluginSlug: string;
  priority: number;
  fn: F;
}

export interface PluginLogger {
  warn: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

const defaultLogger: PluginLogger = {
  warn: (obj, msg) => console.warn(msg, obj),
  error: (obj, msg) => console.error(msg, obj),
};

export class PluginEngine {
  private readonly actionListeners = new Map<string, Array<RegisteredListener<ActionHandler>>>();
  private readonly filterListeners = new Map<string, Array<RegisteredListener<FilterHandler>>>();
  private logger: PluginLogger = defaultLogger;

  /** For the plugin's author, in the server log. */
  warn(details: Record<string, unknown>, message: string): void {
    if (typeof details.plugin === 'string') recordPluginLog(details.plugin, 'warn', message);
    this.logger.warn(details, message);
  }

  setLogger(logger: PluginLogger): void {
    this.logger = logger;
  }

  readonly hooks = {
    on: <T = unknown>(
      action: string,
      fn: ActionHandler<T>,
      priority: number = 10,
      pluginSlug: string = 'core'
    ): void => {
      const list = this.actionListeners.get(action) ?? [];
      list.push({ pluginSlug, priority, fn: fn as ActionHandler });
      list.sort((a, b) => a.priority - b.priority);
      this.actionListeners.set(action, list);
    },

    /**
     * Runs the listeners of one plugin only (payment events). 'delivered': its listeners ran; 'failed':
     * one threw (deliver again); 'unheard': the plugin runs but does not listen to this hook;
     * 'offline': the plugin has no listeners at all (not running).
     */
    emitToPlugin: async <T = unknown>(pluginSlug: string, action: string, payload: T): Promise<'delivered' | 'failed' | 'unheard' | 'offline'> => {
      let ran = false;
      let failed = false;
      for (const listener of this.actionListeners.get(action) ?? []) {
        if (listener.pluginSlug !== pluginSlug) continue;
        ran = true;
        try {
          await listener.fn(payload);
        } catch (err) {
          failed = true;
          this.logger.error({ err, action, pluginSlug }, `Plugin action '${action}' threw an error in '${pluginSlug}' (isolated)`);
        }
      }
      if (ran) return failed ? 'failed' : 'delivered';
      const running = [...this.actionListeners.values()].some((list) => list.some((l) => l.pluginSlug === pluginSlug));
      return running ? 'unheard' : 'offline';
    },

    /** Like emit, but reports which plugins threw (privacy erase must not claim silent success). */
    emitReporting: async <T = unknown>(action: string, payload: T): Promise<Array<{ plugin: string; error: string }>> => {
      const failures: Array<{ plugin: string; error: string }> = [];
      for (const listener of this.actionListeners.get(action) ?? []) {
        try { await listener.fn(payload); } catch (err) {
          failures.push({ plugin: listener.pluginSlug, error: err instanceof Error ? err.message : String(err) });
          this.logger.error({ err, action, pluginSlug: listener.pluginSlug }, `Plugin action '${action}' threw an error in '${listener.pluginSlug}' (isolated)`);
        }
      }
      return failures;
    },

    emit: async <T = unknown>(action: string, payload: T): Promise<void> => {
      const list = this.actionListeners.get(action) ?? [];
      for (const listener of list) {
        try {
          await listener.fn(payload);
        } catch (err) {
          this.logger.error(
            { err, action, pluginSlug: listener.pluginSlug },
            `Plugin action '${action}' threw an error in '${listener.pluginSlug}' (isolated)`
          );
        }
      }
      // Typed variant, like WordPress save_post_{post_type}: save_post for a "course" also fires save_post_course.
      const type = (payload as { postTypeSlug?: unknown } | null)?.postTypeSlug;
      if (action === 'save_post' && typeof type === 'string' && /^[a-z0-9_]{1,32}$/.test(type)) {
        await this.hooks.emit(`save_post_${type}`, payload);
      }
    },
  };

  readonly filters = {
    on: <T = unknown, C = unknown>(
      filterName: string,
      fn: FilterHandler<T, C>,
      priority: number = 10,
      pluginSlug: string = 'core'
    ): void => {
      const list = this.filterListeners.get(filterName) ?? [];
      list.push({ pluginSlug, priority, fn: fn as FilterHandler });
      list.sort((a, b) => a.priority - b.priority);
      this.filterListeners.set(filterName, list);
    },

    /** Like apply, but reports which plugins threw (privacy export must not silently omit data). */
    applyReporting: async <T = unknown, C = unknown>(
      filterName: string, initialValue: T, context?: C,
    ): Promise<{ value: T; failures: Array<{ plugin: string; error: string }> }> => {
      const failures: Array<{ plugin: string; error: string }> = [];
      let currentValue = initialValue;
      for (const listener of this.filterListeners.get(filterName) ?? []) {
        try { currentValue = (await listener.fn(currentValue, context)) as T; } catch (err) {
          failures.push({ plugin: listener.pluginSlug, error: err instanceof Error ? err.message : String(err) });
          this.logger.error({ err, filterName, pluginSlug: listener.pluginSlug }, `Plugin filter '${filterName}' threw an error in '${listener.pluginSlug}' (isolated)`);
        }
      }
      return { value: currentValue, failures };
    },

    apply: async <T = unknown, C = unknown>(
      filterName: string,
      initialValue: T,
      context?: C
    ): Promise<T> => {
      const list = this.filterListeners.get(filterName) ?? [];
      let currentValue = initialValue;
      for (const listener of list) {
        try {
          currentValue = (await listener.fn(currentValue, context)) as T;
        } catch (err) {
          this.logger.error(
            { err, filterName, pluginSlug: listener.pluginSlug },
            `Plugin filter '${filterName}' threw an error in '${listener.pluginSlug}' (isolated)`
          );
        }
      }
      return currentValue;
    },
  };

  /**
   * Runs a plugin's lifecycle export. Unlike a filter, a failure is reported, so that the caller does
   * not record an upgrade as done when it was not.
   */
  async runLifecycle(filterName: string, context: unknown): Promise<string | null> {
    for (const listener of this.filterListeners.get(filterName) ?? []) {
      try {
        await listener.fn(null, context);
      } catch (err) {
        this.logger.error({ err, filterName, pluginSlug: listener.pluginSlug }, `Plugin '${listener.pluginSlug}' failed in ${filterName}`);
        return err instanceof Error ? err.message : String(err);
      }
    }
    return null;
  }

  removeAllForPlugin(pluginSlug: string): void {
    for (const [action, list] of this.actionListeners.entries()) {
      const filtered = list.filter((l) => l.pluginSlug !== pluginSlug);
      if (filtered.length === 0) this.actionListeners.delete(action);
      else this.actionListeners.set(action, filtered);
    }
    for (const [filterName, list] of this.filterListeners.entries()) {
      const filtered = list.filter((l) => l.pluginSlug !== pluginSlug);
      if (filtered.length === 0) this.filterListeners.delete(filterName);
      else this.filterListeners.set(filterName, filtered);
    }
  }

  removeByPluginSlug(pluginSlug: string): void {
    this.removeAllForPlugin(pluginSlug);
  }

  clearAll(): void {
    this.actionListeners.clear();
    this.filterListeners.clear();
  }
}

const GLOBAL_KEY = '__mayo_plugin_engine__';
const g = globalThis as unknown as Record<string, PluginEngine | undefined>;
export const pluginEngine: PluginEngine = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new PluginEngine());
