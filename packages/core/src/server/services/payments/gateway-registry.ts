/**
 * @module services/payments/gateway-registry.ts
 * @description Payment gateways provided by sandboxed plugins (`ctx.payments.gateway(...)`, permission
 * `payments:gateway`). A gateway is addressed as "<plugin-slug>/<id>". Its handlers run in the plugin's
 * own process with the usual RPC timeout; this module only keeps the list of running gateways.
 */

export const GATEWAY_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Handlers a gateway plugin may provide. `checkout` is required. */
export const GATEWAY_OPERATIONS = ['checkout', 'refund', 'webhook'] as const;
export type GatewayOperation = (typeof GATEWAY_OPERATIONS)[number];

export interface GatewayInfo {
  id: string;
  name: string;
  /** ISO 4217, lower case. */
  currencies: string[];
  /** Operations the plugin provided handlers for. */
  operations: GatewayOperation[];
}

export type GatewayRunner = (operation: GatewayOperation, payload: unknown) => Promise<unknown>;

const gateways = new Map<string, { plugin: string; info: GatewayInfo; run: GatewayRunner }>();

/** Checks what a plugin sent; returns a clean copy or a reason. */
export function parseGatewayInfo(raw: unknown): GatewayInfo | string {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = typeof g.id === 'string' ? g.id : '';
  if (!GATEWAY_ID.test(id)) return `Invalid gateway id "${id}" (lowercase letters, digits, "-", "_"; up to 40).`;
  const name = typeof g.name === 'string' ? g.name.trim() : '';
  if (!name || name.length > 60) return 'A gateway needs a name of 1-60 characters.';
  const currencies = Array.isArray(g.currencies) ? g.currencies : [];
  if (currencies.length === 0 || currencies.length > 50 || !currencies.every((c) => typeof c === 'string' && /^[a-z]{3}$/.test(c))) {
    return 'A gateway needs 1-50 currencies as lower-case ISO 4217 codes (e.g. "usd").';
  }
  const operations = Array.isArray(g.operations) ? g.operations : [];
  if (!operations.includes('checkout') || !operations.every((o) => (GATEWAY_OPERATIONS as readonly unknown[]).includes(o))) {
    return 'A gateway needs a checkout handler; other handlers may be refund and webhook.';
  }
  return { id, name, currencies: [...new Set(currencies as string[])], operations: [...new Set(operations as GatewayOperation[])] };
}

export function gatewayKey(plugin: string, id: string): string {
  return `${plugin}/${id}`;
}

/** Returns a reason when the plugin already registered a gateway with this id. */
export function registerPaymentGateway(plugin: string, info: GatewayInfo, run: GatewayRunner): string | null {
  const key = gatewayKey(plugin, info.id);
  if (gateways.has(key)) return `Gateway "${key}" is already registered.`;
  gateways.set(key, { plugin, info, run });
  return null;
}

export function removePaymentGatewaysForPlugin(plugin: string): void {
  for (const [key, g] of gateways) if (g.plugin === plugin) gateways.delete(key);
}

/** Gateways of plugins that are running with an approved `payments:gateway` permission. */
export function listPaymentGateways(): Array<GatewayInfo & { key: string; plugin: string }> {
  return [...gateways.entries()]
    .map(([key, g]) => ({ key, plugin: g.plugin, ...g.info, currencies: [...g.info.currencies], operations: [...g.info.operations] }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** One running gateway by key, or null. */
export function getPaymentGateway(key: string): (GatewayInfo & { key: string; plugin: string }) | null {
  return listPaymentGateways().find((g) => g.key === key) ?? null;
}

/** Runs one handler of a registered gateway; throws when the gateway or handler does not exist. */
export async function runPaymentGateway(key: string, operation: GatewayOperation, payload: unknown): Promise<unknown> {
  const g = gateways.get(key);
  if (!g) throw new Error(`Unknown payment gateway "${key}".`);
  if (!g.info.operations.includes(operation)) throw new Error(`Payment gateway "${key}" has no ${operation} handler.`);
  return g.run(operation, payload);
}
