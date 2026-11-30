import type { Metadata } from "next";
import { Suspense } from "react";
import { LabelPrintScreen } from "@/components/admin/label-print";

export const metadata: Metadata = { title: "Print labels" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

/**
 * CODE-30: labels only, at real size (no admin shell). Access is checked by GET /api/admin/labels/[id].
 * The screen reads the URL (`useParams`), so it renders inside <Suspense> (Cache Components).
 */
export default function Page() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading labels…</p>}>
      <LabelPrintScreen />
    </Suspense>
  );
}
