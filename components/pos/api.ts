/** The register's one fetch helper: same-origin JSON, no cache, readable error messages (+ the server's error code). */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

export async function api<T>(url: string, method = "GET", body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method, cache: "no-store", headers: method === "GET" ? undefined : { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
    const data = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
    if (!res.ok || !data) return { ok: false, status: res.status, code: data?.error?.code ?? null, message: data?.error?.message ?? "Something went wrong." };
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0, code: null, message: "No connection. Check the store Wi-Fi / 4G and try again." };
  }
}
