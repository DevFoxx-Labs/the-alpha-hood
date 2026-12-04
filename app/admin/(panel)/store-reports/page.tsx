import type { Metadata } from "next";
import { Suspense } from "react";
import { PosReportsScreen } from "@/components/admin/pos-reports";

export const metadata: Metadata = { title: "Store reports" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return (
    <Suspense>
      <PosReportsScreen />
    </Suspense>
  );
}
