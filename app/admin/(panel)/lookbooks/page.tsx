import type { Metadata } from "next";
import { Suspense } from "react";
import { LookbookLibraryScreen } from "@/components/admin/lookbook-library";

export const metadata: Metadata = { title: "Lookbooks" };

/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return (
    <Suspense fallback={<div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />}>
      <LookbookLibraryScreen />
    </Suspense>
  );
}
