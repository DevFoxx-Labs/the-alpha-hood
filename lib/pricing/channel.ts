/**
 * Sales channels (POS.md SALE-03/04, OMNICHANNEL.md HQ-01). The ONE price engine serves both:
 * - `web`: the online store (shipping, COD fee, express, prepaid offer; GST by the delivery state);
 * - `pos`: a counter sale in a store (no shipping / COD / express / prepaid offer; place of supply = the store's
 *   state, so always CGST + SGST).
 * A promotion may name the channels it runs on (`channels`); absent = every channel (today's promotions keep
 * working unchanged).
 */
export const SALES_CHANNELS = ["web", "pos"] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];

export interface ChannelScoped {
  channels?: readonly SalesChannel[];
}

export function runsOn(p: ChannelScoped, channel: SalesChannel): boolean {
  return !p.channels || p.channels.length === 0 || p.channels.includes(channel);
}

export function forChannel<T extends ChannelScoped>(list: readonly T[], channel: SalesChannel): T[] {
  return list.filter((p) => runsOn(p, channel));
}
