"use client";

import { Add01Icon, GpsSignal01Icon, Location01Icon, PencilEdit02Icon, WarehouseIcon } from "@hugeicons/core-free-icons";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INDIAN_STATES } from "@/lib/checkout/address-types";
import {
  AMENITIES,
  AMENITY_LABEL,
  DAY_LABEL,
  DEFAULT_WAREHOUSE_CODE,
  emptyDraft,
  isPublicLocation,
  type Location,
  type LocationDraft,
  LOCATION_STATUSES,
  LOCATION_TYPES,
  type LocationStatus,
  STATUS_LABEL,
  TYPE_LABEL,
} from "@/lib/locations/types";
import { cn } from "@/lib/utils";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { call } from "./provider-kit";
import { AButton, AIcon, AInput, ALabel, ASelect, ATextarea, Card, DataTable, ErrorState, PageHeader, StatusBadge } from "./ui";

/**
 * Admin → Stores & locations (OMNI-M0, LOC-01). The warehouse that ships online orders (WH-01) plus every store,
 * outlet, kiosk and pop-up, with what the public store locator may show. The server validates everything
 * (lib/locations/types.ts); this form only collects and shows its field errors.
 */
const AddressMap = dynamic(() => import("@/components/address/address-map"), {
  ssr: false,
  loading: () => <div className="h-[280px] w-full animate-pulse rounded-md bg-muted" aria-hidden="true" />,
});

const STATUS_TONE: Record<LocationStatus, "pending" | "success" | "warning" | "neutral"> = {
  planned: "pending",
  active: "success",
  temporarily_closed: "warning",
  closed: "neutral",
};

function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!url) return;
    setError(null);
    try {
      setData(await adminApi<T>(url));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load.");
    }
  }, [url]);
  useEffect(() => {
    let cancelled = false;
    if (!url) return;
    adminApi<T>(url)
      .then((d) => !cancelled && (setData(d), setError(null)))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      cancelled = true;
    };
  }, [url]);
  return { data, error, reload };
}

// ── List ──────────────────────────────────────────────────────────────────────────────────────────

export function LocationsScreen() {
  const { can } = useAdmin();
  const { data, error, reload } = useLoad<{ locations: Location[] }>("/api/admin/locations");
  const writable = can("locations.write");
  if (error) return <ErrorState message={error} onRetry={reload} />;
  const rows = data?.locations ?? null;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Stores & locations"
        description="Where your stock sits: the warehouse that ships online orders, and every store or outlet. Choose what the public store locator shows."
        action={
          writable ? (
            <AButton asChild>
              <Link href="/admin/stores/new">
                <AIcon icon={Add01Icon} /> Add location
              </Link>
            </AButton>
          ) : null
        }
      />
      <DataTable
        rows={rows}
        rowKey={(l) => l.id}
        empty={{ title: "No locations yet", description: "Add your first store to show it on the store locator." }}
        columns={[
          {
            key: "name",
            header: "Location",
            cell: (l) => (
              <div className="flex items-center gap-2.5">
                <AIcon icon={l.type === "warehouse" ? WarehouseIcon : Location01Icon} className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="truncate">{l.name}</p>
                  <p className="text-xs font-normal text-muted-foreground">
                    {l.code} · {TYPE_LABEL[l.type]}
                  </p>
                </div>
              </div>
            ),
          },
          { key: "city", header: "City", cell: (l) => (l.address.city ? `${l.address.city}, ${l.address.state}` : "—") },
          { key: "status", header: "Status", cell: (l) => <StatusBadge status={l.status} label={STATUS_LABEL[l.status]} tone={STATUS_TONE[l.status]} /> },
          {
            key: "online",
            header: "Ships online orders",
            cell: (l) => (l.capabilities.fulfilsOnline ? (l.code === DEFAULT_WAREHOUSE_CODE ? "Yes (main)" : "Yes") : "No"),
          },
          {
            key: "locator",
            header: "On store locator",
            cell: (l) => (isPublicLocation(l) ? "Shown" : l.type === "warehouse" ? "Never (private)" : l.showOnLocator ? "Not yet — needs pin / open status" : "Hidden"),
          },
          {
            key: "edit",
            header: <span className="sr-only">Actions</span>,
            className: "text-right",
            cell: (l) => (
              <AButton variant="ghost" size="sm" asChild>
                <Link href={`/admin/stores/${l.id}`} aria-label={`${writable ? "Edit" : "View"} ${l.name}`}>
                  <AIcon icon={PencilEdit02Icon} /> {writable ? "Edit" : "View"}
                </Link>
              </AButton>
            ),
          },
        ]}
        footer={rows ? <div className="border-t border-border bg-muted/20 px-4 py-3 text-xs text-muted-foreground">Showing {rows.length} locations</div> : null}
      />
    </div>
  );
}

// ── Editor ────────────────────────────────────────────────────────────────────────────────────────

export function LocationEditorScreen() {
  const params = useParams<{ id?: string }>();
  const id = params.id && params.id !== "new" ? params.id : null;
  const { data, error, reload } = useLoad<{ location: Location }>(id ? `/api/admin/locations/${id}` : null);
  if (id && error) return <ErrorState message={error} onRetry={reload} />;
  if (id && !data) return <div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />;
  return <LocationForm key={data?.location.version ?? "new"} existing={data?.location ?? null} onSaved={reload} />;
}

const toDraft = (l: Location): LocationDraft => ({
  name: l.name, type: l.type, status: l.status, region: l.region, address: l.address, geo: l.geo, phone: l.phone, whatsapp: l.whatsapp,
  email: l.email, gstin: l.gstin, hours: l.hours, specialDays: l.specialDays, capabilities: l.capabilities, safetyStock: l.safetyStock,
  showOnLocator: l.showOnLocator, description: l.description, amenities: l.amenities, reopensOn: l.reopensOn,
});

function LocationForm({ existing, onSaved }: { existing: Location | null; onSaved: () => Promise<void> }) {
  const router = useRouter();
  const { can } = useAdmin();
  const writable = can("locations.write");
  const [draft, setDraft] = useState<LocationDraft>(() => (existing ? toDraft(existing) : emptyDraft("store")));
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const isMain = existing?.code === DEFAULT_WAREHOUSE_CODE;
  const isWarehouse = draft.type === "warehouse";
  const set = <K extends keyof LocationDraft>(k: K, v: LocationDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setAddr = (k: keyof LocationDraft["address"], v: string) => setDraft((d) => ({ ...d, address: { ...d.address, [k]: v } }));
  const setCap = (k: keyof LocationDraft["capabilities"], v: boolean) => setDraft((d) => ({ ...d, capabilities: { ...d.capabilities, [k]: v } }));
  const err = (k: string) => (errors[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null);

  // ── Pin ⇄ address (SL-01): "Use current location", map taps / drags and the pincode all help fill the address. ──
  const [focus, setFocus] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [mapNote, setMapNote] = useState<string | null>(null);
  const lookup = useRef(0);

  /** A new pin: suggest area / city / state / pincode from it. Every field stays editable. */
  const placePin = useCallback(async (p: { lat: number; lng: number }) => {
    const geo = { lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 };
    setDraft((d) => ({ ...d, geo }));
    setMapNote("Finding the address for this spot…");
    const n = ++lookup.current;
    try {
      const r = await adminApi<{ suggestion: { pincode: string; city: string; state: string; area: string } | null }>(`/api/admin/locations/geo?lat=${geo.lat.toFixed(6)}&lng=${geo.lng.toFixed(6)}`);
      if (n !== lookup.current) return;
      const sug = r.suggestion;
      if (!sug) return setMapNote("Pin placed. We couldn't read the address here — type it above.");
      setDraft((d) => ({
        ...d,
        address: {
          ...d.address,
          line2: d.address.line2 || sug.area,
          city: sug.city || d.address.city,
          state: (INDIAN_STATES as readonly string[]).includes(sug.state) ? (sug.state as LocationDraft["address"]["state"]) : d.address.state,
          pincode: sug.pincode || d.address.pincode,
        },
      }));
      setMapNote("Pin placed — pincode, city, state and area filled in. Check them and add the shop / building and street.");
    } catch (e) {
      if (n === lookup.current) setMapNote(e instanceof Error ? `Pin placed. ${e.message}` : "Pin placed. Type the address above.");
    }
  }, []);

  /** Asks the browser for this device's location only when the button is pressed (just-in-time). */
  const useCurrentLocation = () => {
    if (!("geolocation" in navigator)) return setMapNote("This browser can't share its location. Tap the map instead.");
    setLocating(true);
    setMapNote("Asking your browser for your location…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        void placePin({ lat: pos.coords.latitude, lng: pos.coords.longitude }).then(() => {
          if (pos.coords.accuracy > 200) setMapNote((m) => `${m ?? ""} Location is approximate (±${Math.round(pos.coords.accuracy)} m) — drag the pin onto the shop entrance.`.trim());
        });
      },
      (e) => {
        setLocating(false);
        setMapNote(e.code === e.PERMISSION_DENIED ? "Location access was blocked. Allow it in your browser settings, or tap the map to place the pin." : "Couldn't get your location. Tap the map to place the pin.");
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  /** A complete pincode with no pin yet: centre the map on that area. */
  const onPincode = (value: string) => {
    const pin = value.replace(/\D/g, "").slice(0, 6);
    setAddr("pincode", pin);
    if (pin.length !== 6 || draft.geo) return;
    adminApi<{ position: { lat: number; lng: number } | null }>(`/api/admin/locations/geo?pincode=${pin}`)
      .then((r) => r.position && setFocus(r.position))
      .catch(() => undefined);
  };

  const save = async () => {
    setBusy(true);
    setErrors({});
    const r = existing
      ? await call<{ location: Location }>(`/api/admin/locations/${existing.id}`, "PUT", { version: existing.version, draft }, `/admin/stores/${existing.id}`)
      : await call<{ location: Location }>("/api/admin/locations", "POST", { code, draft }, "/admin/stores/new");
    setBusy(false);
    if (!r.ok) {
      setErrors(r.fields);
      return notify("error", r.message);
    }
    notify("success", existing ? "Location saved" : "Location added");
    if (!existing) router.replace(`/admin/stores/${r.data.location.id}`);
    else await onSaved();
  };

  const publicPreview = useMemo(() => isPublicLocation({ ...draft }), [draft]);

  const text = (k: keyof LocationDraft, label: string, props: React.ComponentProps<"input"> = {}, help?: string) => (
    <div className="space-y-1.5">
      <ALabel htmlFor={`loc-${k}`}>{label}</ALabel>
      <AInput id={`loc-${k}`} value={String(draft[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} aria-invalid={!!errors[k] || undefined} disabled={!writable} {...props} />
      {errors[k] ? err(k) : help ? <p className="text-xs text-muted-foreground">{help}</p> : null}
    </div>
  );
  const addr = (k: keyof LocationDraft["address"], label: string, props: React.ComponentProps<"input"> = {}) => (
    <div className="space-y-1.5">
      <ALabel htmlFor={`loc-a-${k}`}>{label}</ALabel>
      <AInput id={`loc-a-${k}`} value={draft.address[k]} onChange={(e) => setAddr(k, e.target.value)} aria-invalid={!!errors[`address.${k}`] || undefined} disabled={!writable} {...props} />
      {err(`address.${k}`)}
    </div>
  );
  const check = (checked: boolean, onChange: (v: boolean) => void, label: string, help: string, disabled = false, errKey?: string) => (
    <label className={cn("flex items-start gap-3 rounded-md border border-border p-3", disabled && "opacity-60")}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-foreground" checked={checked} disabled={disabled || !writable} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{help}</span>
        {errKey ? err(errKey) : null}
      </span>
    </label>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        back
        title={existing ? existing.name : "Add a location"}
        description={existing ? `${existing.code} · ${TYPE_LABEL[existing.type]}${isMain ? " · ships every online order" : ""}` : "A store, outlet, kiosk or pop-up — or another warehouse."}
      />
      <form
        noValidate
        className="grid gap-6 lg:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="space-y-5 lg:col-span-2">
          <Card title="Basics">
            <div className="grid gap-4 sm:grid-cols-2">
              {existing ? (
                <div className="space-y-1.5">
                  <ALabel>Code</ALabel>
                  <p className="font-mono text-sm">{existing.code}</p>
                  <p className="text-xs text-muted-foreground">Fixed — it becomes part of this location&apos;s bill numbers.</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <ALabel htmlFor="loc-code">Code</ALabel>
                  <AInput id="loc-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 7))} placeholder="MUM-01" className="font-mono" aria-invalid={!!errors.code || undefined} />
                  {errors.code ? err("code") : <p className="text-xs text-muted-foreground">2–4 letters, a dash, 2 digits. Can&apos;t be changed later.</p>}
                </div>
              )}
              {text("name", "Name", { maxLength: 80, placeholder: "Bandra West" })}
              <div className="space-y-1.5">
                <ALabel>Type</ALabel>
                <ASelect
                  label="Type"
                  className="w-full"
                  value={draft.type}
                  onValueChange={(v) => {
                    if (!writable || isMain) return;
                    const t = v as LocationDraft["type"];
                    setDraft((d) => ({ ...d, type: t, ...(t === "warehouse" ? { showOnLocator: false, capabilities: { ...d.capabilities, sellsInStore: false, clickAndCollect: false } } : {}) }));
                  }}
                  options={LOCATION_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] }))}
                />
                {err("type")}
              </div>
              <div className="space-y-1.5">
                <ALabel>Status</ALabel>
                <ASelect label="Status" className="w-full" value={draft.status} onValueChange={(v) => writable && set("status", v as LocationStatus)} options={LOCATION_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))} />
                {err("status")}
              </div>
              {draft.status === "temporarily_closed" ? text("reopensOn", "Reopens on", { type: "date" }, "Shown on the store page while it is closed.") : null}
              {text("region", "Region", { maxLength: 40, placeholder: "Mumbai" }, "Optional. Groups locations in reports.")}
            </div>
          </Card>

          <Card title="Address & map pin">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">{addr("line1", "Shop / building, street", { maxLength: 120 })}</div>
              {addr("line2", "Area (optional)", { maxLength: 120 })}
              {addr("landmark", "Landmark (optional)", { maxLength: 80 })}
              {addr("city", "City", { maxLength: 60 })}
              <div className="space-y-1.5">
                <ALabel>State</ALabel>
                <ASelect label="State" className="w-full" value={draft.address.state} placeholder="Choose the state" onValueChange={(v) => writable && setAddr("state", v)} options={INDIAN_STATES.map((s) => ({ value: s, label: s }))} />
                {err("address.state")}
              </div>
              <div className="space-y-1.5">
                <ALabel htmlFor="loc-a-pincode">Pincode</ALabel>
                <AInput id="loc-a-pincode" value={draft.address.pincode} inputMode="numeric" maxLength={6} onChange={(e) => onPincode(e.target.value)} aria-invalid={!!errors["address.pincode"] || undefined} disabled={!writable} />
                {err("address.pincode")}
              </div>
            </div>
            <div className="mt-4 space-y-2">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <ALabel>Map pin</ALabel>
                  <p className="text-xs text-muted-foreground">Standing in the shop? Use your current location. Or tap the map / drag the pin to the entrance.</p>
                </div>
                {writable ? (
                  <AButton type="button" variant="outline" size="sm" onClick={useCurrentLocation} loading={locating}>
                    <AIcon icon={GpsSignal01Icon} /> Use current location
                  </AButton>
                ) : null}
              </div>
              <div className={cn("overflow-hidden rounded-md", !writable && "pointer-events-none")}>
                <AddressMap value={draft.geo} focus={focus} onChange={(p) => void placePin(p)} />
              </div>
              {mapNote ? (
                <p className="text-xs text-muted-foreground" role="status">
                  {mapNote}
                </p>
              ) : null}
              {err("geo")}
              {draft.geo && writable ? (
                <AButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    lookup.current++;
                    setMapNote(null);
                    set("geo", null);
                  }}
                >
                  Remove pin
                </AButton>
              ) : null}
            </div>
          </Card>

          <Card title="Opening hours">
            <div className="space-y-2">
              {DAY_LABEL.map((day, i) => {
                const h = draft.hours[i];
                return (
                  <div key={day} className="flex flex-wrap items-center gap-3">
                    <span className="w-24 text-sm">{day}</span>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-foreground"
                        checked={h !== null}
                        disabled={!writable}
                        onChange={(e) => setDraft((d) => ({ ...d, hours: d.hours.map((x, j) => (j === i ? (e.target.checked ? { open: "11:00", close: "21:00" } : null) : x)) }))}
                      />
                      Open
                    </label>
                    {h ? (
                      <>
                        <AInput aria-label={`${day} opens`} type="time" className="h-9 w-28" value={h.open} disabled={!writable} onChange={(e) => setDraft((d) => ({ ...d, hours: d.hours.map((x, j) => (j === i && x ? { ...x, open: e.target.value } : x)) }))} />
                        <span className="text-xs text-muted-foreground">to</span>
                        <AInput aria-label={`${day} closes`} type="time" className="h-9 w-28" value={h.close} disabled={!writable} onChange={(e) => setDraft((d) => ({ ...d, hours: d.hours.map((x, j) => (j === i && x ? { ...x, close: e.target.value } : x)) }))} />
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">Closed</span>
                    )}
                    {err(`hours.${i}`)}
                  </div>
                );
              })}
            </div>
          </Card>

          {!isWarehouse ? (
            <Card title="Store page">
              <div className="grid gap-4 sm:grid-cols-2">
                {text("phone", "Store phone", { inputMode: "tel", maxLength: 20, placeholder: "022 2640 1234" }, "A business number — never a staff member's personal phone.")}
                {text("whatsapp", "WhatsApp (optional)", { inputMode: "tel", maxLength: 20 })}
                {text("email", "Store email (optional)", { type: "email", maxLength: 254 })}
                <div className="space-y-1.5 sm:col-span-2">
                  <ALabel htmlFor="loc-description">Short description (optional)</ALabel>
                  <ATextarea id="loc-description" rows={3} maxLength={400} value={draft.description} disabled={!writable} onChange={(e) => set("description", e.target.value)} />
                  {err("description")}
                </div>
                <fieldset className="space-y-2 sm:col-span-2">
                  <legend className="text-sm font-medium">Amenities</legend>
                  <div className="flex flex-wrap gap-2">
                    {AMENITIES.map((a) => {
                      const on = draft.amenities.includes(a);
                      return (
                        <label key={a} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm", on ? "border-foreground" : "border-border")}>
                          <input type="checkbox" className="h-4 w-4 accent-foreground" checked={on} disabled={!writable} onChange={(e) => set("amenities", e.target.checked ? [...draft.amenities, a] : draft.amenities.filter((x) => x !== a))} />
                          {AMENITY_LABEL[a]}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              </div>
            </Card>
          ) : (
            <Card title="Contact (private)">
              <div className="grid gap-4 sm:grid-cols-2">
                {text("phone", "Warehouse phone (optional)", { inputMode: "tel", maxLength: 20 })}
                {text("email", "Warehouse email (optional)", { type: "email", maxLength: 254 })}
              </div>
            </Card>
          )}
        </div>

        <div className="space-y-5">
          <Card title="What this location does">
            <div className="space-y-2">
              {check(draft.capabilities.fulfilsOnline, (v) => setCap("fulfilsOnline", v), "Ships online orders", isMain ? "The main warehouse always ships online orders." : "Its stock may be used for online orders (ship-from-store comes in a later step; until then online orders ship from WH-01).", isMain, "capabilities.fulfilsOnline")}
              {check(draft.capabilities.sellsInStore, (v) => setCap("sellsInStore", v), "Sells at a counter", "Uses the POS when it arrives.", isWarehouse, "capabilities.sellsInStore")}
              {check(draft.capabilities.acceptsReturns, (v) => setCap("acceptsReturns", v), "Takes returns", "Including online orders brought to the store.")}
              {check(draft.capabilities.clickAndCollect, (v) => setCap("clickAndCollect", v), "Click & collect", "Customers pick up online orders here (later step).", isWarehouse, "capabilities.clickAndCollect")}
            </div>
            {draft.capabilities.fulfilsOnline && !isMain ? (
              <div className="mt-3 space-y-1.5">
                <ALabel htmlFor="loc-safety">Safety stock per size</ALabel>
                <AInput id="loc-safety" type="number" min={0} max={20} className="w-24" value={draft.safetyStock} disabled={!writable} onChange={(e) => set("safetyStock", Number(e.target.value))} />
                {errors.safetyStock ? err("safetyStock") : <p className="text-xs text-muted-foreground">Units kept back from online orders so the last piece on the rail isn&apos;t sold twice.</p>}
              </div>
            ) : null}
          </Card>

          <Card title="Tax">
            {text("gstin", "GSTIN (optional)", { maxLength: 15, placeholder: "27ABCDE1234F1Z5", className: "font-mono uppercase" }, "The GSTIN registered in this location's state. Needed before it can sell at a counter.")}
          </Card>

          {!isWarehouse ? (
            <Card title="Store locator">
              {check(draft.showOnLocator, (v) => set("showOnLocator", v), "Show on the store locator", "Listed on /stores with its own page once it is open and has a map pin.", false, "showOnLocator")}
              <p className={cn("mt-3 rounded-md px-3 py-2 text-xs", publicPreview ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
                {publicPreview ? "After saving, customers will see this location." : draft.showOnLocator ? "Not visible yet: it needs a map pin and the status Open or Temporarily closed." : "Hidden from customers."}
              </p>
            </Card>
          ) : (
            <Card title="Store locator">
              <p className="text-sm text-muted-foreground">Warehouses are never shown to customers — their address stays private.</p>
            </Card>
          )}

          {writable ? (
            <AButton type="submit" className="w-full" loading={busy}>
              {existing ? "Save changes" : "Add location"}
            </AButton>
          ) : (
            <p className="text-xs text-muted-foreground">You can view locations; only the owner or a store manager can change them.</p>
          )}
        </div>
      </form>
    </div>
  );
}
