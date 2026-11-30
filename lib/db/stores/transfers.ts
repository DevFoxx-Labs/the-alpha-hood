import type { ClientSession } from "mongodb";
import { DEFAULT_WAREHOUSE_CODE } from "@/lib/locations/types";
import { StockError } from "@/lib/stock/ledger";
import { moveNote, sortedLines, type TransferStore, transferMoveRef } from "@/lib/stock/transfers";
import type { Transfer, TransferEvent, TransferLine } from "@/lib/stock/types";
import { type MongoConn, mongoTx } from "../mongo";
import type { Primitives } from "../primitives";
import { fromJson, isUniqueViolation, type SqlDb, sqlTx, toIso } from "../sql";

/**
 * Stock transfers on the own backend (INV-05). Each step is ONE transaction: lock the transfer row, check
 * (status, version), lock the stock levels in a fixed order, check stock, update levels + append movements, then
 * write the new status. From WH-01 only units no checkout holds may leave (on hand − live reservations).
 */
type Doc = { lines: TransferLine[]; interState: boolean; events: TransferEvent[] };
const WH = DEFAULT_WAREHOUSE_CODE;

// ── SQL ──────────────────────────────────────────────────────────────────────────────────────────

export function createSqlTransferStore(db: SqlDb, p: Primitives): TransferStore {
  type Row = { id: string; number: string; from_code: string; to_code: string; status: string; doc: unknown; version: number | string; created_at: Date | string; updated_at: Date | string };
  const view = (r: Row): Transfer => {
    const d = fromJson<Doc>(r.doc, { lines: [], interState: false, events: [] });
    return { id: r.id, number: r.number, fromCode: r.from_code, toCode: r.to_code, status: r.status as Transfer["status"], lines: d.lines, interState: d.interState, events: d.events, version: Number(r.version), createdAt: toIso(r.created_at), updatedAt: toIso(r.updated_at) };
  };
  const docOf = (t: Pick<Transfer, "lines" | "interState" | "events">): string => JSON.stringify({ lines: t.lines, interState: t.interState, events: t.events });

  /** Level rows for a non-WH location are created at 0 before the transaction (PostgreSQL: a duplicate key would abort it). */
  async function ensureLevels(code: string, lines: TransferLine[]) {
    if (code === WH) return;
    for (const l of lines) {
      if (await db.selectFrom("stock_levels").select("on_hand").where("location_code", "=", code).where("product_id", "=", l.productId).where("size", "=", l.size).executeTakeFirst()) continue;
      try {
        await db.insertInto("stock_levels").values({ location_code: code, product_id: l.productId, size: l.size, on_hand: 0 }).execute();
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
  }

  async function held(trx: SqlDb, productId: string, size: string, now: Date) {
    const r = await trx
      .selectFrom("inventory_reservation_items as i")
      .innerJoin("inventory_reservations as r", "r.reference", "i.reference")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<number>("i.quantity"), eb.lit(0)).as("held"))
      .where("i.product_id", "=", productId)
      .where("i.size", "=", size)
      .where("r.state", "=", "held")
      .where("r.expires_at", ">", now)
      .executeTakeFirst();
    return Number(r?.held ?? 0);
  }

  /** Locks the transfer row; returns it only in the expected status + version. */
  async function lockAt(trx: SqlDb, id: string, status: Transfer["status"], version: number) {
    const r = await trx.selectFrom("stock_transfers").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
    if (!r || r.status !== status || Number(r.version) !== version) return null;
    return view(r);
  }

  async function save(trx: SqlDb, t: Transfer, status: Transfer["status"], event: TransferEvent, lines = t.lines) {
    const next: Transfer = { ...t, status, lines, events: [...t.events, event], version: t.version + 1, updatedAt: event.at };
    await trx.updateTable("stock_transfers").set({ status, doc: docOf(next), version: next.version, updated_at: new Date(event.at) }).where("id", "=", t.id).where("version", "=", t.version).execute();
    return next;
  }

  /** Applies signed changes to one location's levels (locked, fixed order) and appends the movements. */
  async function move(trx: SqlDb, t: Transfer, code: string, dir: "out" | "in", lines: { productId: string; size: string; qty: number }[], event: TransferEvent) {
    const now = new Date(event.at);
    for (const l of sortedLines(lines)) {
      const cur = await trx.selectFrom("stock_levels").select("on_hand").where("location_code", "=", code).where("product_id", "=", l.productId).where("size", "=", l.size).forUpdate().executeTakeFirst();
      const onHand = Number(cur?.on_hand ?? 0);
      if (!cur) throw new StockError("below_zero", `No stock row for ${l.productId} ${l.size} at ${code}`);
      if (dir === "out") {
        const free = onHand - (code === WH ? await held(trx, l.productId, l.size, now) : 0);
        if (free < l.qty) throw new StockError("below_zero", `Only ${Math.max(0, free)} of ${l.productId} ${l.size} free at ${code}`);
      }
      const after = dir === "out" ? onHand - l.qty : onHand + l.qty;
      await trx.updateTable("stock_levels").set({ on_hand: after }).where("location_code", "=", code).where("product_id", "=", l.productId).where("size", "=", l.size).execute();
      await trx
        .insertInto("stock_movements")
        .values({ ref: transferMoveRef(t.id, dir, l), location_code: code, product_id: l.productId, size: l.size, delta: dir === "out" ? -l.qty : l.qty, on_hand_after: after, reason: dir === "out" ? "transfer_out" : "transfer_in", actor: event.actor, note: moveNote(t, dir), created_at: now })
        .execute();
    }
  }

  const get = async (id: string) => {
    const r = await db.selectFrom("stock_transfers").selectAll().where("id", "=", id).executeTakeFirst();
    return r ? view(r) : null;
  };

  return {
    async create(t) {
      await db
        .insertInto("stock_transfers")
        .values({ id: t.id, number: t.number, from_code: t.fromCode, to_code: t.toCode, status: t.status, doc: docOf(t), version: t.version, created_at: new Date(t.createdAt), updated_at: new Date(t.updatedAt) })
        .execute();
      return t;
    },
    get,
    async list(q = {}) {
      let sel = db.selectFrom("stock_transfers").selectAll();
      if (q.status) sel = sel.where("status", "=", q.status);
      if (q.location) sel = sel.where((eb) => eb.or([eb("from_code", "=", q.location!), eb("to_code", "=", q.location!)]));
      return (await sel.orderBy("created_at", "desc").orderBy("number", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async nextNumber() {
      return `TRF-${String(await p.next("stock_transfer")).padStart(6, "0")}`;
    },
    async dispatch(id, expectedVersion, event) {
      const pre = await get(id);
      if (!pre || pre.status !== "requested" || pre.version !== expectedVersion) return null;
      await ensureLevels(pre.fromCode, pre.lines);
      return sqlTx(db, async (trx) => {
        const t = await lockAt(trx, id, "requested", expectedVersion);
        if (!t) return null;
        await move(trx, t, t.fromCode, "out", t.lines, event);
        return save(trx, t, "dispatched", event);
      });
    },
    async receive(id, expectedVersion, received, event) {
      const pre = await get(id);
      if (!pre || pre.status !== "dispatched" || pre.version !== expectedVersion) return null;
      await ensureLevels(pre.toCode, pre.lines);
      return sqlTx(db, async (trx) => {
        const t = await lockAt(trx, id, "dispatched", expectedVersion);
        if (!t) return null;
        const lines = t.lines.map((l, i) => ({ ...l, received: received[i] }));
        await move(trx, t, t.toCode, "in", lines.filter((l) => l.received > 0).map((l) => ({ productId: l.productId, size: l.size, qty: l.received })), event);
        return save(trx, t, "received", event, lines);
      });
    },
    async cancel(id, expectedVersion, event) {
      return sqlTx(db, async (trx) => {
        const t = await lockAt(trx, id, "requested", expectedVersion);
        return t ? save(trx, t, "cancelled", event) : null;
      });
    },
  };
}

// ── MongoDB ──────────────────────────────────────────────────────────────────────────────────────

export function createMongoTransferStore(conn: Promise<MongoConn>, p: Primitives): TransferStore {
  type TDoc = Omit<Transfer, "id" | "createdAt" | "updatedAt"> & { _id: string; createdAt: Date; updatedAt: Date };
  type LevelDoc = { _id: string; location_code: string; product_id: string; size: string; on_hand: number; v?: number };
  type ResDoc = { _id: string; state: string; expires_at: Date; items: { key: string; quantity: number }[] };
  const col = async () => (await conn).db.collection<TDoc>("stock_transfers");
  const view = (d: TDoc): Transfer => {
    const { _id, createdAt, updatedAt, ...rest } = d;
    return { ...rest, id: _id, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
  };

  async function move(c: MongoConn, session: ClientSession, t: Transfer, code: string, dir: "out" | "in", lines: { productId: string; size: string; qty: number }[], event: TransferEvent) {
    const now = new Date(event.at);
    const levels = c.db.collection<LevelDoc>("stock_levels");
    for (const l of sortedLines(lines)) {
      const id = `${code}::${l.productId}::${l.size}`;
      // Upsert + touch: concurrent checkouts / transfers on the same level write-conflict and retry.
      const cur = await levels.findOneAndUpdate({ _id: id }, { $setOnInsert: { location_code: code, product_id: l.productId, size: l.size, on_hand: 0 }, $inc: { v: 1 } }, { upsert: true, session, returnDocument: "after" });
      const onHand = cur?.on_hand ?? 0;
      if (dir === "out") {
        let heldUnits = 0;
        if (code === WH) {
          const key = `${l.productId}::${l.size}`;
          for (const r of await c.db.collection<ResDoc>("inventory_reservations").find({ state: "held", expires_at: { $gt: now }, "items.key": key }, { session }).toArray()) {
            for (const i of r.items) if (i.key === key) heldUnits += i.quantity;
          }
        }
        if (onHand - heldUnits < l.qty) throw new StockError("below_zero", `Only ${Math.max(0, onHand - heldUnits)} of ${l.productId} ${l.size} free at ${code}`);
      }
      const after = dir === "out" ? onHand - l.qty : onHand + l.qty;
      await levels.updateOne({ _id: id }, { $set: { on_hand: after } }, { session });
      await c.db
        .collection<{ _id: string; [k: string]: unknown }>("stock_movements")
        .insertOne({ _id: transferMoveRef(t.id, dir, l), location_code: code, product_id: l.productId, size: l.size, delta: dir === "out" ? -l.qty : l.qty, on_hand_after: after, reason: dir === "out" ? "transfer_out" : "transfer_in", actor: event.actor, note: moveNote(t, dir), created_at: now }, { session });
    }
  }

  async function step(id: string, from: Transfer["status"], to: Transfer["status"], version: number, event: TransferEvent, stock?: (c: MongoConn, s: ClientSession, t: Transfer) => Promise<TransferLine[] | void>) {
    const c = await conn;
    return mongoTx(c, async (session) => {
      const d = await c.db.collection<TDoc>("stock_transfers").findOne({ _id: id, status: from, version }, { session });
      if (!d) return null;
      const t = view(d);
      const lines = (stock ? await stock(c, session, t) : undefined) ?? t.lines;
      const r = await c.db
        .collection<TDoc>("stock_transfers")
        .findOneAndUpdate({ _id: id, status: from, version }, { $set: { status: to, lines, version: version + 1, updatedAt: new Date(event.at) }, $push: { events: event } }, { session, returnDocument: "after" });
      return r ? view(r) : null;
    });
  }

  return {
    async create(t) {
      const { id, createdAt, updatedAt, ...rest } = t;
      await (await col()).insertOne({ ...rest, _id: id, createdAt: new Date(createdAt), updatedAt: new Date(updatedAt) });
      return t;
    },
    async get(id) {
      const d = await (await col()).findOne({ _id: id });
      return d ? view(d) : null;
    },
    async list(q = {}) {
      const filter: Record<string, unknown> = {};
      if (q.status) filter.status = q.status;
      if (q.location) filter.$or = [{ fromCode: q.location }, { toCode: q.location }];
      return (await (await col()).find(filter).sort({ createdAt: -1, number: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map(view);
    },
    async nextNumber() {
      return `TRF-${String(await p.next("stock_transfer")).padStart(6, "0")}`;
    },
    dispatch: (id, version, event) => step(id, "requested", "dispatched", version, event, (c, s, t) => move(c, s, t, t.fromCode, "out", t.lines, event)),
    receive: (id, version, received, event) =>
      step(id, "dispatched", "received", version, event, async (c, s, t) => {
        const lines = t.lines.map((l, i) => ({ ...l, received: received[i] }));
        await move(c, s, t, t.toCode, "in", lines.filter((l) => l.received > 0).map((l) => ({ productId: l.productId, size: l.size, qty: l.received })), event);
        return lines;
      }),
    cancel: (id, version, event) => step(id, "requested", "cancelled", version, event),
  };
}
