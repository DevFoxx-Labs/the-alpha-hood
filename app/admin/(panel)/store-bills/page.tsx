import type { Metadata } from "next";
import { PosSalesScreen } from "@/components/admin/pos-sales";

export const metadata: Metadata = { title: "Store bills" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <PosSalesScreen />;
}
