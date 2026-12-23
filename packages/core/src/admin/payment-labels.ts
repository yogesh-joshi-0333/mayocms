/**
 * Which gateway took an order, as shown on the admin Payments screen: the built-in providers by
 * name, a plugin gateway as "<plugin>/<id>" (TASKS R2.1 slice 5).
 */
export interface OrderProviderFields {
  provider?: string | null;
  gateway?: string | null;
}

const BUILT_IN: Record<string, string> = { stripe: 'Stripe', razorpay: 'Razorpay' };

export function paidVia(order: OrderProviderFields): string {
  if (order.provider === 'gateway') return order.gateway ? `plugin gateway ${order.gateway}` : 'plugin gateway';
  return BUILT_IN[order.provider ?? 'stripe'] ?? (order.provider as string);
}
