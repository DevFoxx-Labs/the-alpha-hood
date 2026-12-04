"use client";

import { Add01Icon, ArrowLeft01Icon } from "@hugeicons/core-free-icons";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useState } from "react";
import type { StoredLookbook } from "@/lib/cms/homepage";
import type { LookbookEntry } from "@/lib/cms/lookbook-library";
import { adminApi, notify, useAdmin } from "./admin-shell";
import { Field, LookbookFields, type LookbookLimits, type LookStatsRow, type StyleStock } from "./homepage-editor";
import { AButton, AIcon, AInput, Card, Confirm, EmptyState, ErrorState, FormDialog, PageHeader, StatusBadge } from "./ui";

/**
 * Admin → Lookbooks (LB-D3 / A9): every lookbook with its own page `/lookbook/<slug>`.
 * - List: title, page address, status, last change; "New lookbook".
 * - Edit (`?edit=<slug>`): the same form as the homepage lookbook (page mode). "Save draft" never changes the store;
 *   "Publish" makes the draft live (the old live version goes to "Earlier versions"); "Restore" copies an earlier
 *   version into the draft; Archive / Unarchive; Delete (drafts and archived only, with a confirmation).
 * The screen only collects choices — the server (lib/cms/lookbook-library.ts) validates and refuses a stale save.
 */
interface View {
  revision: number;
  entries: LookbookEntry[];
  stock: Record<string, StyleStock>;
  productTitles: Record<string, string>;
  lookbookImages: string[];
  limits: LookbookLimits & { entries: number; history: number };
  stats: Record<string, LookStatsRow[]>;
  statsSince: string | null;
  /** LB-D6: films built by scripts/build-brand-film.py. */
  films: string[];
}

const STATUS: Record<LookbookEntry["status"], { label: string; tone: "pending" | "success" | "neutral" }> = {
  draft: { label: "Draft", tone: "pending" },
  published: { label: "Live", tone: "success" },
  archived: { label: "Archived", tone: "neutral" },
};
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");
const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);

export function LookbookLibraryScreen() {
  const { can } = useAdmin();
  const canEdit = can("catalog.write");
  const router = useRouter();
  const params = useSearchParams();
  const editing = params.get("edit");
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = () => setNonce((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    adminApi<View>("/api/admin/lookbooks")
      .then((v) => !cancelled && (setView(v), setError(null)))
      .catch((e) => !cancelled && setError(errText(e)));
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  /** One library action; the server answers with the new revision, then the list reloads. */
  async function act(body: Record<string, unknown>, done: string): Promise<boolean> {
    if (!view) return false;
    try {
      await adminApi("/api/admin/lookbooks", { method: "POST", body: { revision: view.revision, ...body } });
      notify("success", done);
      reload();
      return true;
    } catch (e) {
      notify("error", errText(e));
      return false;
    }
  }

  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!view) return <div className="h-64 animate-pulse rounded-xl bg-muted" aria-busy="true" />;
  const entry = editing ? view.entries.find((e) => e.slug === editing) : undefined;
  if (editing && entry) return <EntryEditor key={`${entry.slug}-${view.revision}`} entry={entry} view={view} canEdit={canEdit} act={act} onBack={() => router.replace("/admin/lookbooks")} />;
  return <LibraryList view={view} canEdit={canEdit} act={act} onOpen={(slug) => router.replace(`/admin/lookbooks?edit=${encodeURIComponent(slug)}`)} />;
}

function LibraryList({ view, canEdit, act, onOpen }: { view: View; canEdit: boolean; act: (b: Record<string, unknown>, done: string) => Promise<boolean>; onOpen: (slug: string) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Lookbooks"
        description="Lookbooks with their own page (/lookbook/…). Edit a draft, publish it when it's ready, archive it when the season ends. The homepage lookbook can show any live one (Admin → Homepage → Runway lookbook → Looks from)."
        action={
          canEdit ? (
            <AButton
              size="sm"
              disabled={view.entries.length >= view.limits.entries}
              onClick={() => {
                setTitle("");
                setSlug("");
                setSlugTouched(false);
                setOpen(true);
              }}
            >
              <AIcon icon={Add01Icon} /> New lookbook
            </AButton>
          ) : undefined
        }
      />
      {view.entries.length === 0 ? (
        <EmptyState title="No lookbooks yet" description="Create one, add looks and pieces, then publish it. It gets its own page and appears in /lookbook." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                {["Lookbook", "Page", "Status", "Looks", "Last change", ""].map((h) => (
                  <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.entries.map((e) => (
                <tr key={e.slug} className="border-b border-border last:border-0">
                  <th scope="row" className="px-4 py-3 text-left font-medium">
                    {e.draft.title}
                    {e.published && e.published.title !== e.draft.title ? <span className="block text-xs font-normal text-muted-foreground">Live: {e.published.title}</span> : null}
                  </th>
                  <td className="px-4 py-3 font-mono text-xs">/lookbook/{e.slug}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={e.status} tone={STATUS[e.status].tone} label={STATUS[e.status].label} />
                  </td>
                  <td className="px-4 py-3 tabular-nums">{e.draft.looks.length}</td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{when(e.updatedAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <AButton size="sm" variant="outline" onClick={() => onOpen(e.slug)}>
                      {canEdit ? "Edit" : "View"}
                    </AButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="New lookbook"
        description="It starts as a draft with two placeholder looks. Nothing shows on the store until you publish."
        submitLabel="Create draft"
        onSubmit={async () => {
          if (await act({ action: "create", title, slug }, "Draft created")) {
            setOpen(false);
            onOpen(slug);
          }
        }}
      >
        <div className="space-y-4">
          <Field id={`${id}-t`} label="Title" help="Up to 40 characters, e.g. Autumn Winter 2026.">
            <AInput
              id={`${id}-t`}
              value={title}
              maxLength={40}
              onChange={(e) => {
                setTitle(e.target.value);
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
            />
          </Field>
          <Field id={`${id}-s`} label="Page address" help="Lower-case letters, numbers and dashes. Can't be changed later (shared links use it).">
            <div className="flex items-center gap-1 text-sm">
              <span className="text-muted-foreground">/lookbook/</span>
              <AInput
                id={`${id}-s`}
                value={slug}
                maxLength={50}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value.toLowerCase());
                }}
              />
            </div>
          </Field>
        </div>
      </FormDialog>
    </div>
  );
}

function EntryEditor({ entry, view, canEdit, act, onBack }: { entry: LookbookEntry; view: View; canEdit: boolean; act: (b: Record<string, unknown>, done: string) => Promise<boolean>; onBack: () => void }) {
  const [draft, setDraft] = useState<StoredLookbook>(entry.draft);
  const [titles, setTitles] = useState(view.productTitles);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const run = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    const ok = await act({ slug: entry.slug, ...body }, done);
    setBusy(false);
    if (ok) setDirty(false);
    return ok;
  };
  const differs = JSON.stringify(entry.published) !== JSON.stringify(entry.draft);
  return (
    <div className="space-y-5 pb-20">
      <PageHeader
        title={draft.title || entry.slug}
        description={`/lookbook/${entry.slug} · ${STATUS[entry.status].label}${entry.publishedAt ? ` · published ${when(entry.publishedAt)}` : ""}${entry.published && differs ? " · the draft has changes that aren't live yet" : ""}`}
        action={
          <AButton size="sm" variant="ghost" onClick={onBack}>
            <AIcon icon={ArrowLeft01Icon} /> All lookbooks
          </AButton>
        }
      />

      <Card
        title="Draft"
        action={
          canEdit ? (
            <div className="flex flex-wrap gap-2">
              <AButton size="sm" variant="outline" disabled={busy || !dirty} onClick={() => void run({ action: "save_draft", draft }, "Draft saved — the store didn't change")}>
                Save draft
              </AButton>
              <Confirm
                trigger={
                  <AButton size="sm" disabled={busy || dirty || (!differs && entry.status === "published")}>
                    {entry.published ? "Publish changes" : "Publish"}
                  </AButton>
                }
                title={entry.published ? "Publish the draft?" : "Publish this lookbook?"}
                description={entry.published ? "The draft replaces what visitors see now. The current version is kept under Earlier versions." : `It goes live at /lookbook/${entry.slug} and in the lookbook list.`}
                confirmLabel="Publish"
                onConfirm={() => run({ action: "publish" }, "Published")}
              />
            </div>
          ) : undefined
        }
      >
        {dirty ? <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">Unsaved changes — save the draft before publishing.</p> : null}
        <LookbookFields
          mode="page"
          value={draft}
          onChange={(v) => {
            setDraft(v);
            setDirty(true);
          }}
          builtIns={view.lookbookImages}
          stock={view.stock}
          stats={view.stats[entry.slug] ?? []}
          statsSince={view.statsSince}
          afterOptions={[]}
          films={view.films}
          titles={titles}
          onTitles={(t) => setTitles((x) => ({ ...x, ...t }))}
          limits={view.limits}
          disabled={!canEdit || busy}
        />
      </Card>

      <Card title={`Earlier versions · ${entry.history.length}/${view.limits.history}`}>
        {entry.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Each time you publish, the version it replaces is kept here (the last {view.limits.history}).</p>
        ) : (
          <ul className="divide-y divide-border">
            {entry.history.map((h, i) => (
              <li key={h.savedAt + i} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  {h.lookbook.title} · {h.lookbook.looks.length} looks
                  <span className="block text-xs text-muted-foreground">Live until {when(h.savedAt)}</span>
                </span>
                {canEdit ? (
                  <Confirm
                    trigger={
                      <AButton size="sm" variant="outline" disabled={busy}>
                        Restore to draft
                      </AButton>
                    }
                    title="Restore this version to the draft?"
                    description="It replaces the current draft (unsaved changes are lost). Nothing changes on the store until you publish."
                    confirmLabel="Restore"
                    onConfirm={() => run({ action: "restore", version: i }, "Version restored to the draft")}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canEdit ? (
        <Card title="Status">
          <div className="flex flex-wrap items-center gap-2">
            {entry.status === "published" ? (
              <Confirm
                trigger={
                  <AButton size="sm" variant="outline" disabled={busy}>
                    Archive
                  </AButton>
                }
                title="Archive this lookbook?"
                description="It moves to the Archive in /lookbook. Its page stays readable, without a discount. You can bring it back."
                confirmLabel="Archive"
                onConfirm={() => run({ action: "archive" }, "Archived")}
              />
            ) : null}
            {entry.status === "archived" ? (
              <AButton size="sm" variant="outline" disabled={busy} onClick={() => void run({ action: "unarchive" }, "Live again")}>
                Unarchive
              </AButton>
            ) : null}
            {entry.status !== "published" ? (
              <Confirm
                trigger={
                  <AButton size="sm" variant="outline" disabled={busy} className="text-red-600">
                    Delete
                  </AButton>
                }
                title="Delete this lookbook?"
                description={`The draft, the published version and the earlier versions of /lookbook/${entry.slug} are removed. Shared links stop working. This can't be undone.`}
                confirmLabel="Delete"
                destructive
                onConfirm={async () => {
                  if (await run({ action: "delete" }, "Deleted")) onBack();
                }}
              />
            ) : (
              <span className="text-xs text-muted-foreground">A live lookbook can&apos;t be deleted — archive it first.</span>
            )}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
