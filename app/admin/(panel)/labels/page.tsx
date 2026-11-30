import type { Metadata } from "next";
import { LabelsScreen } from "@/components/admin/labels";

export const metadata: Metadata = { title: "Labels" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <LabelsScreen />;
}
