import { RegisterApp } from "@/components/pos/register-app";

/** POS-M1a register: enrol, sign in with a PIN, look up tags. Every action is checked by /api/pos/* on the server. */
export default function Page() {
  return <RegisterApp />;
}
