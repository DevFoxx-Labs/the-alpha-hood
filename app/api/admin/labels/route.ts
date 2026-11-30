import { audit, requireStaff } from "@/lib/admin/auth";
import { adminWrite, privateJson } from "@/lib/admin/http";
import { locks } from "@/lib/concurrency/lock";
import { createLabelJob, resolveLabelJobs } from "@/lib/codes/labels";
import { labelDeps, labelError } from "@/lib/codes/labels-http";
import { asObject, rejectUnknownFields } from "@/lib/validation";

/**
 * CODE-30 barcode label jobs. GET (`catalog.labels`): recent jobs. POST (`catalog.labels`, audited)
 * `{ template, source: { type: "product", productId, quantities } | { type: "transfer", transferId } | { type: "scan", codes } }`
 * → the job to print (≤ 500 labels a job, ≤ 2,000 a day per person). The SKU, title and colour on every label come
 * from the catalogue on the server.
 */

export async function GET(request: Request) {
  const auth = await requireStaff(request, "catalog.labels");
  if (!auth.ok) return auth.response;
  try {
    const jobs = await resolveLabelJobs().list(30);
    return privateJson({ jobs: jobs.map((j) => ({ id: j.id, createdAt: j.createdAt, template: j.template, total: j.total, source: j.source, lines: j.lines.length })) });
  } catch (error) {
    return labelError(error);
  }
}

export async function POST(request: Request) {
  const w = await adminWrite(request, "catalog.labels", "labels", 16_384);
  if (!w.ok) return w.response;
  try {
    const body = asObject(w.body);
    rejectUnknownFields(body, ["template", "source", "mfd"]);
    // One job at a time per person, so the daily cap can't be raced.
    const job = await locks.run(`labels:${w.staff.id}`, () => createLabelJob(labelDeps(), body, w.staff.id));
    await audit(w, "labels.print", `labels:${job.id}`, { template: job.template, total: job.total, source: job.source.type, ref: job.source.ref ?? "" });
    return privateJson({ job }, { status: 201 });
  } catch (error) {
    return labelError(error);
  }
}
