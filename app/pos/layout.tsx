import type { Metadata } from "next";
import { Toaster } from "sonner";

export const metadata: Metadata = { title: "Register · The Alpha Hood", robots: { index: false, follow: false, nocache: true } };

/** The counter register (POS-M1a): admin tokens (`.admin-root`), full screen, no store chrome, never indexed. */
export default function PosLayout({ children }: LayoutProps<"/pos">) {
  return (
    <div className="admin-root min-h-dvh bg-background font-sans text-foreground">
      {children}
      <Toaster position="top-right" richColors closeButton />
    </div>
  );
}
