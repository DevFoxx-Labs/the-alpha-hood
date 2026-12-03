import type { Metadata } from "next";
import { StoreDayScreen } from "@/components/admin/pos-store-day";

export const metadata: Metadata = { title: "Store today" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <StoreDayScreen />;
}
