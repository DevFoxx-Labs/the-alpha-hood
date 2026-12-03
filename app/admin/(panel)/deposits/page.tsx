import type { Metadata } from "next";
import { DepositsScreen } from "@/components/admin/pos-store-day";

export const metadata: Metadata = { title: "Bank deposits" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <DepositsScreen />;
}
