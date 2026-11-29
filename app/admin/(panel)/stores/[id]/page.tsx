import type { Metadata } from "next";
import { LocationEditorScreen } from "@/components/admin/locations";

export const metadata: Metadata = { title: "Location" };
/** Personal to the signed-in staff member: no instant static shell expected (admin-panel-design §8). */
export const instant = false;

export default function Page() {
  return <LocationEditorScreen />;
}
