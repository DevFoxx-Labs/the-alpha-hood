import type { Metadata } from "next";
import { TransfersScreen } from "@/components/admin/transfers";

export const metadata: Metadata = { title: "Transfers" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <TransfersScreen />;
}
