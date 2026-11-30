import type { Metadata } from "next";
import { ReceiveScreen } from "@/components/admin/scan/receive";

export const metadata: Metadata = { title: "Receive by scan" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <ReceiveScreen />;
}
