"use client";

import { Add01Icon } from "@hugeicons/core-free-icons";
import { useCallback, useEffect, useState } from "react";
import type { Location } from "@/lib/locations/types";
import { POS_ROLE_META, POS_ROLES, type PosRole } from "@/lib/pos/permissions";
import { adminApi, notify } from "./admin-shell";
import { call } from "./provider-kit";
import { AButton, AIcon, AInput, ALabel, ASelect, Card, Confirm, DataTable, ErrorState, FormDialog, PageHeader, StatusBadge } from "./ui";

/**
 * Admin → Stores → Registers & POS staff (POS-M1a). Registers are enrolled with a one-time pairing code (10 min);
 * POS staff get a one-time setup code (24 h) to choose their own PIN on a register. Both codes are shown ONCE here
 * and never again (only hashes are stored). Every change ends the affected register sessions and is audited.
 */
type Device = { id: string; storeCode: string; name: string; status: "pending" | "active" | "revoked"; enrolledAt: string | null; pairingExpiresAt: string | null };
type Person = { id: string; name: string; status: "active" | "disabled"; assignments: { storeCode: string; role: PosRole }[]; pin: "set" | "locked" | "waiting_for_setup" | "none"; pinSetAt: string | null };
type Secret = { title: string; code: string; hint: string } | null;

function useLoad<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    adminApi<T>(url)
      .then((d) => !cancelled && (setData(d), setError(null)))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      cancelled = true;
    };
  }, [url, tick]);
  return { data, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

const PIN_LABEL: Record<Person["pin"], { label: string; tone: "success" | "danger" | "pending" | "neutral" }> = {
  set: { label: "PIN set", tone: "success" },
  locked: { label: "Locked", tone: "danger" },
  waiting_for_setup: { label: "Waiting for PIN", tone: "pending" },
  none: { label: "No PIN", tone: "neutral" },
};

export function PosAdminScreen() {
  const devices = useLoad<{ devices: Device[] }>("/api/admin/pos/devices");
  const staff = useLoad<{ staff: Person[] }>("/api/admin/pos/staff");
  const locs = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const stores = (locs.data?.locations ?? []).filter((l) => l.type !== "warehouse" && l.status !== "closed" && l.capabilities.sellsInStore);
  const [secret, setSecret] = useState<Secret>(null);
  const [newDevice, setNewDevice] = useState<{ storeCode: string; name: string } | null>(null);
  const [newPerson, setNewPerson] = useState<{ name: string; storeCode: string; role: PosRole } | null>(null);

  const deviceAction = async (d: Device, action: "revoke" | "new_code") => {
    const r = await call<{ pairingCode?: string }>(`/api/admin/pos/devices/${d.id}`, "POST", { action }, "/admin/pos");
    if (!r.ok) return notify("error", r.message);
    if (r.data.pairingCode) setSecret({ title: `Pairing code for ${d.name}`, code: r.data.pairingCode, hint: "On the register open /pos and type this code within 10 minutes. It works once." });
    else notify("success", "Register revoked — it stopped working");
    devices.reload();
  };
  const personAction = async (p: Person, action: "disable" | "enable" | "unlock" | "reset_pin") => {
    const r = await call<{ setupCode?: string }>(`/api/admin/pos/staff/${p.id}`, "POST", { action }, "/admin/pos");
    if (!r.ok) return notify("error", r.message);
    if (r.data.setupCode) setSecret({ title: `Setup code for ${p.name}`, code: r.data.setupCode, hint: "Give it to them in person. They choose their own PIN on a register of their store within 24 hours." });
    else notify("success", action === "unlock" ? "PIN unlocked" : action === "disable" ? "Disabled — signed out everywhere" : "Enabled");
    staff.reload();
  };
  const createDevice = async () => {
    if (!newDevice) return;
    const r = await call<{ pairingCode: string }>("/api/admin/pos/devices", "POST", newDevice, "/admin/pos");
    if (!r.ok) return notify("error", r.message);
    setNewDevice(null);
    setSecret({ title: `Pairing code for ${newDevice.name}`, code: r.data.pairingCode, hint: "On the register open /pos and type this code within 10 minutes. It works once." });
    devices.reload();
  };
  const createPerson = async () => {
    if (!newPerson) return;
    const r = await call<{ setupCode: string }>("/api/admin/pos/staff", "POST", { name: newPerson.name, assignments: [{ storeCode: newPerson.storeCode, role: newPerson.role }] }, "/admin/pos");
    if (!r.ok) return notify("error", r.message);
    setNewPerson(null);
    setSecret({ title: `Setup code for ${newPerson.name}`, code: r.data.setupCode, hint: "Give it to them in person. They choose their own PIN on a register of their store within 24 hours." });
    staff.reload();
  };

  if (devices.error) return <ErrorState message={devices.error} onRetry={devices.reload} />;
  return (
    <div className="space-y-5">
      <PageHeader title="Registers & POS staff" description="Enrol counter registers and add the people who sell. PINs are chosen by each person on a register; you never see them." />

      <Card title="Registers" action={<AButton size="sm" onClick={() => setNewDevice({ storeCode: stores[0]?.code ?? "", name: "Counter 1" })} disabled={stores.length === 0}><AIcon icon={Add01Icon} /> Add register</AButton>}>
        {stores.length === 0 ? <p className="mb-3 text-sm text-muted-foreground">No store can sell at a counter yet — in Stores & locations, open a store and tick “Sells at a counter”.</p> : null}
        <DataTable
          rows={devices.data?.devices ?? null}
          rowKey={(d) => d.id}
          empty={{ title: "No registers", description: "Add one, then type its pairing code on the counter PC or tablet." }}
          columns={[
            { key: "n", header: "Register", cell: (d) => `${d.storeCode} · ${d.name}` },
            { key: "s", header: "Status", cell: (d) => <StatusBadge status={d.status} label={d.status === "pending" ? "Waiting for pairing" : d.status === "active" ? "Enrolled" : "Revoked"} tone={d.status === "active" ? "success" : d.status === "pending" ? "pending" : "neutral"} /> },
            { key: "e", header: "Enrolled", cell: (d) => (d.enrolledAt ? new Date(d.enrolledAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—") },
            {
              key: "a",
              header: <span className="sr-only">Actions</span>,
              className: "text-right",
              cell: (d) => (
                <span className="flex justify-end gap-1">
                  <AButton size="sm" variant="ghost" onClick={() => void deviceAction(d, "new_code")}>New code</AButton>
                  {d.status !== "revoked" ? (
                    <Confirm trigger={<AButton size="sm" variant="ghost">Revoke</AButton>} title={`Revoke ${d.name}?`} description="It stops working at once and everyone signed in on it is signed out. Use this for a lost or stolen device." confirmLabel="Revoke" destructive onConfirm={() => deviceAction(d, "revoke")} />
                  ) : null}
                </span>
              ),
            },
          ]}
        />
      </Card>

      <Card title="POS staff" action={<AButton size="sm" onClick={() => setNewPerson({ name: "", storeCode: stores[0]?.code ?? "", role: "pos_cashier" })} disabled={stores.length === 0}><AIcon icon={Add01Icon} /> Add person</AButton>}>
        {staff.error ? (
          <ErrorState message={staff.error} onRetry={staff.reload} />
        ) : (
          <DataTable
            rows={staff.data?.staff ?? null}
            rowKey={(p) => p.id}
            empty={{ title: "No POS staff", description: "Add the people who sell at the counter." }}
            columns={[
              { key: "n", header: "Name", cell: (p) => p.name },
              { key: "r", header: "Stores", cell: (p) => p.assignments.map((a) => `${a.storeCode} · ${POS_ROLE_META[a.role].label}`).join(", ") },
              { key: "p", header: "PIN", cell: (p) => <StatusBadge status={p.pin} label={PIN_LABEL[p.pin].label} tone={PIN_LABEL[p.pin].tone} /> },
              { key: "s", header: "Status", cell: (p) => (p.status === "active" ? "Active" : "Disabled") },
              {
                key: "a",
                header: <span className="sr-only">Actions</span>,
                className: "text-right",
                cell: (p) => (
                  <span className="flex flex-wrap justify-end gap-1">
                    {p.pin === "locked" ? <AButton size="sm" variant="ghost" onClick={() => void personAction(p, "unlock")}>Unlock</AButton> : null}
                    <Confirm trigger={<AButton size="sm" variant="ghost">Reset PIN</AButton>} title={`Reset ${p.name}'s PIN?`} description="Their PIN stops working and they're signed out. You get a new setup code for them." confirmLabel="Reset PIN" onConfirm={() => personAction(p, "reset_pin")} />
                    {p.status === "active" ? (
                      <Confirm trigger={<AButton size="sm" variant="ghost">Disable</AButton>} title={`Disable ${p.name}?`} description="They can't sign in on any register, and are signed out now." confirmLabel="Disable" destructive onConfirm={() => personAction(p, "disable")} />
                    ) : (
                      <AButton size="sm" variant="ghost" onClick={() => void personAction(p, "enable")}>Enable</AButton>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>

      {newDevice ? (
        <FormDialog open onOpenChange={(o) => !o && setNewDevice(null)} title="Add a register" description="A counter PC or tablet for one store." submitLabel="Create & show pairing code" onSubmit={() => void createDevice()}>
          <div className="space-y-1.5">
            <ALabel>Store</ALabel>
            <ASelect label="Store" className="w-full" value={newDevice.storeCode} onValueChange={(v) => setNewDevice({ ...newDevice, storeCode: v })} options={stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))} />
          </div>
          <div className="space-y-1.5">
            <ALabel htmlFor="dev-name">Name</ALabel>
            <AInput id="dev-name" maxLength={40} value={newDevice.name} onChange={(e) => setNewDevice({ ...newDevice, name: e.target.value })} />
          </div>
        </FormDialog>
      ) : null}
      {newPerson ? (
        <FormDialog open onOpenChange={(o) => !o && setNewPerson(null)} title="Add a person" description="They get a one-time setup code to choose their own PIN." submitLabel="Create & show setup code" onSubmit={() => void createPerson()}>
          <div className="space-y-1.5">
            <ALabel htmlFor="pst-name">Name shown on the register</ALabel>
            <AInput id="pst-name" maxLength={40} value={newPerson.name} onChange={(e) => setNewPerson({ ...newPerson, name: e.target.value })} placeholder="e.g. Anita S." />
          </div>
          <div className="space-y-1.5">
            <ALabel>Store</ALabel>
            <ASelect label="Store" className="w-full" value={newPerson.storeCode} onValueChange={(v) => setNewPerson({ ...newPerson, storeCode: v })} options={stores.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}` }))} />
          </div>
          <div className="space-y-1.5">
            <ALabel>Role</ALabel>
            <ASelect label="Role" className="w-full" value={newPerson.role} onValueChange={(v) => setNewPerson({ ...newPerson, role: v as PosRole })} options={POS_ROLES.map((r) => ({ value: r, label: `${POS_ROLE_META[r].label} — ${POS_ROLE_META[r].subtitle}` }))} />
          </div>
        </FormDialog>
      ) : null}
      {secret ? (
        <FormDialog open onOpenChange={(o) => !o && setSecret(null)} title={secret.title} description="Shown only now — it can't be looked up later." submitLabel="Done" onSubmit={() => setSecret(null)}>
          <p className="text-center font-mono text-4xl font-bold tracking-[0.2em]" aria-label={`Code ${secret.code.split("").join(" ")}`}>
            {secret.code.slice(0, 4)} {secret.code.slice(4)}
          </p>
          <p className="text-sm text-muted-foreground">{secret.hint}</p>
        </FormDialog>
      ) : null}
    </div>
  );
}
