import type { Metadata } from "next";
import { StockScreen } from "@/components/admin/stock";

export const metadata: Metadata = { title: "Stock by location" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <StockScreen />;
}
