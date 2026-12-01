import type { Metadata } from "next";
import { PosShiftsScreen } from "@/components/admin/pos-shifts";

export const metadata: Metadata = { title: "Shifts & cash" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <PosShiftsScreen />;
}
