import type { Metadata } from "next";
import { StockScanScreen } from "@/components/admin/scan/stock-scan";

export const metadata: Metadata = { title: "Scan stock" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <StockScanScreen />;
}
