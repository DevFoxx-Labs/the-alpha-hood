import type { Metadata } from "next";
import { CustomerDisplay } from "@/components/pos/customer-display";

export const metadata: Metadata = { title: "Customer display · The Alpha Hood", robots: { index: false, follow: false, nocache: true } };

/** POS-DEV-05: open this on the second monitor from the register ("Customer screen"). Read-only; no sign-in. */
export default function Page() {
  return <CustomerDisplay />;
}
