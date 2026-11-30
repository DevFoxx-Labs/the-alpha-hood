import type { Metadata } from "next";
import { NewTransferScreen } from "@/components/admin/transfers";

export const metadata: Metadata = { title: "New transfer" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <NewTransferScreen />;
}
