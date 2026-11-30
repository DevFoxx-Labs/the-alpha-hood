import type { Metadata } from "next";
import { PosAdminScreen } from "@/components/admin/pos-admin";

export const metadata: Metadata = { title: "Registers & POS staff" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <PosAdminScreen />;
}
