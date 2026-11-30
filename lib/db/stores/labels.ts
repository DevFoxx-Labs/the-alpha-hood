import type { LabelJob } from "@/lib/codes/label-types";
import type { LabelJobStore } from "@/lib/codes/labels";
import type { MongoConn } from "../mongo";
import { fromJson, type SqlDb, toIso } from "../sql";

/** CODE-30 label jobs on the own backend. Append-only: no update or delete path. */
type Doc = Pick<LabelJob, "source" | "lines" | "hang">;

export function createSqlLabelJobStore(db: SqlDb): LabelJobStore {
  type Row = { id: string; actor: string; template: string; total: number | string; doc: unknown; created_at: Date | string };
  const view = (r: Row): LabelJob => {
    const d = fromJson<Doc>(r.doc, { source: { type: "scan", ref: null }, lines: [] });
    return { id: r.id, actor: r.actor, template: r.template as LabelJob["template"], total: Number(r.total), createdAt: toIso(r.created_at), source: d.source, lines: d.lines, ...(d.hang ? { hang: d.hang } : {}) };
  };
  return {
    async create(job) {
      await db.insertInto("label_jobs").values({ id: job.id, actor: job.actor, template: job.template, total: job.total, doc: JSON.stringify({ source: job.source, lines: job.lines, ...(job.hang ? { hang: job.hang } : {}) } satisfies Doc), created_at: new Date(job.createdAt) }).execute();
      return job;
    },
    async get(id) {
      const r = await db.selectFrom("label_jobs").selectAll().where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    async list(limit = 50) {
      return (await db.selectFrom("label_jobs").selectAll().orderBy("created_at", "desc").limit(Math.min(Math.max(limit, 1), 200)).execute()).map(view);
    },
    async labelsSince(actor, since) {
      const r = await db.selectFrom("label_jobs").select((eb) => eb.fn.coalesce(eb.fn.sum<number>("total"), eb.lit(0)).as("n")).where("actor", "=", actor).where("created_at", ">=", since).executeTakeFirst();
      return Number(r?.n ?? 0);
    },
  };
}

export function createMongoLabelJobStore(conn: Promise<MongoConn>): LabelJobStore {
  type MDoc = Omit<LabelJob, "id" | "createdAt"> & { _id: string; createdAt: Date };
  const col = async () => (await conn).db.collection<MDoc>("label_jobs");
  const view = (d: MDoc): LabelJob => {
    const { _id, createdAt, ...rest } = d;
    return { ...rest, id: _id, createdAt: createdAt.toISOString() };
  };
  return {
    async create(job) {
      const { id, createdAt, ...rest } = job;
      await (await col()).insertOne({ ...rest, _id: id, createdAt: new Date(createdAt) });
      return job;
    },
    async get(id) {
      const d = await (await col()).findOne({ _id: id });
      return d ? view(d) : null;
    },
    async list(limit = 50) {
      return (await (await col()).find().sort({ createdAt: -1 }).limit(Math.min(Math.max(limit, 1), 200)).toArray()).map(view);
    },
    async labelsSince(actor, since) {
      const [r] = await (await col()).aggregate<{ n: number }>([{ $match: { actor, createdAt: { $gte: since } } }, { $group: { _id: null, n: { $sum: "$total" } } }]).toArray();
      return r?.n ?? 0;
    },
  };
}
