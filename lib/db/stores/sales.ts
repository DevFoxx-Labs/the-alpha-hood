import { formatDocumentNumber, seriesCounter } from "@/lib/orders/document-series";
import { type CompleteSaleInput, SaleShiftClosedError, type SaleStore, saleBatchRef, saleMoveNote, saleMoves } from "@/lib/pos/sale-store";
import type { PosSale } from "@/lib/pos/sale-types";
import type { Shift } from "@/lib/pos/shift-types";
import { checkMoves, levelKey, moveRef, StockError } from "@/lib/stock/ledger";
import { isMongoDuplicate, type MongoConn, mongoTx } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb, sqlTx } from "../sql";

/**
 * POS sales on the own backend (POS-M1c). `complete` is one transaction: shift row locked → stock levels locked in
 * a fixed order and lowered (refused below zero) → the series counter locked and incremented → shift cash updated →
 * bill inserted (UNIQUE number, UNIQUE register + key). A failure rolls everything back, so numbers stay gap-free.
 */
class Replay extends Error {
  constructor(public readonly sale: PosSale) {
    super("replay");
  }
}

export function createSqlSaleStore(db: SqlDb): SaleStore {
  const view = (r: { doc: unknown }) => fromJson<PosSale>(r.doc, null as unknown as PosSale);
  const byKey = async (deviceId: string, key: string) => {
    const r = await db.selectFrom("pos_sales").select("doc").where("device_id", "=", deviceId).where("idem_key", "=", key).executeTakeFirst();
    return r ? view(r) : null;
  };

  /** Rows created at 0 BEFORE the transaction (PostgreSQL aborts a transaction on a duplicate key). */
  async function ensureRows(input: CompleteSaleInput, counter: string) {
    for (const m of saleMoves(input.sale)) {
      if (await db.selectFrom("stock_levels").select("on_hand").where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).executeTakeFirst()) continue;
      try {
        await db.insertInto("stock_levels").values({ location_code: m.locationCode, product_id: m.productId, size: m.size, on_hand: 0 }).execute();
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
    if (!(await db.selectFrom("counters").select("value").where("name", "=", counter).executeTakeFirst())) {
      try {
        await db.insertInto("counters").values({ name: counter, value: 0 }).execute();
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
  }

  return {
    async complete(input) {
      const prior = await byKey(input.sale.deviceId, input.sale.key);
      if (prior) return { sale: prior, replay: true };
      const counter = seriesCounter(input.prefix, input.fy);
      const moves = checkMoves(saleBatchRef(input.sale.id), saleMoves(input.sale));
      await ensureRows(input, counter);
      const now = new Date(input.sale.createdAt);
      try {
        const sale = await sqlTx(db, async (trx) => {
          const again = await trx.selectFrom("pos_sales").select("doc").where("device_id", "=", input.sale.deviceId).where("idem_key", "=", input.sale.key).executeTakeFirst();
          if (again) throw new Replay(view(again));
          const sr = await trx.selectFrom("pos_shifts").select(["doc", "status", "version"]).where("id", "=", input.shift.id).forUpdate().executeTakeFirst();
          if (!sr || sr.status !== "open") throw new SaleShiftClosedError();
          for (const [i, m] of moves.entries()) {
            const cur = await trx.selectFrom("stock_levels").select("on_hand").where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).forUpdate().executeTakeFirst();
            const onHand = Number(cur?.on_hand ?? 0);
            if (onHand + m.delta < 0) throw new StockError("below_zero", `Only ${onHand} of ${m.productId} size ${m.size} in this store`);
            await trx.updateTable("stock_levels").set({ on_hand: onHand + m.delta }).where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).execute();
            await trx
              .insertInto("stock_movements")
              .values({ ref: moveRef(saleBatchRef(input.sale.id), i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: onHand + m.delta, reason: "sale", actor: input.sale.cashierId, note: saleMoveNote(input.sale), created_at: now })
              .execute();
          }
          const c = await trx.selectFrom("counters").select("value").where("name", "=", counter).forUpdate().executeTakeFirst();
          const seq = Number(c?.value ?? 0) + 1;
          const number = formatDocumentNumber(input.prefix, input.fy, seq);
          await trx.updateTable("counters").set({ value: seq }).where("name", "=", counter).execute();
          const shift = fromJson<Shift>(sr.doc, null as unknown as Shift);
          const version = Number(sr.version) + 1;
          const nextShift: Shift = { ...shift, cashSales: shift.cashSales + input.shift.cashIn, sales: shift.sales + input.shift.amount, version };
          await trx.updateTable("pos_shifts").set({ doc: JSON.stringify(nextShift), version }).where("id", "=", input.shift.id).where("version", "=", Number(sr.version)).execute();
          const sale: PosSale = { ...input.sale, number };
          await trx
            .insertInto("pos_sales")
            .values({ id: sale.id, number, store_code: sale.storeCode, device_id: sale.deviceId, shift_id: sale.shiftId, idem_key: sale.key, business_date: sale.businessDate, created_at: now, total: sale.totals.payable, doc: JSON.stringify(sale) })
            .execute();
          return sale;
        });
        return { sale, replay: false };
      } catch (e) {
        if (e instanceof Replay) return { sale: e.sale, replay: true };
        if (isUniqueViolation(e)) {
          const won = await byKey(input.sale.deviceId, input.sale.key); // a parallel retry of the same key won
          if (won) return { sale: won, replay: true };
        }
        throw e;
      }
    },
    async get(id) {
      const r = await db.selectFrom("pos_sales").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    byKey,
    async list(q) {
      let sel = db.selectFrom("pos_sales").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.shiftId) sel = sel.where("shift_id", "=", q.shiftId);
      if (q.from) sel = sel.where("business_date", ">=", q.from);
      if (q.to) sel = sel.where("business_date", "<=", q.to);
      return (await sel.orderBy("created_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
  };
}

export function createMongoSaleStore(conn: Promise<MongoConn>): SaleStore {
  type Doc = PosSale & { _id: string };
  type LevelDoc = { _id: string; location_code: string; product_id: string; size: string; on_hand: number; v?: number };
  type MoveDoc = { _id: string; location_code: string; product_id: string; size: string; delta: number; on_hand_after: number; reason: string; actor: string | null; note: string; created_at: Date };
  type ShiftDoc = Shift & { _id: string; openDevice: string | null };
  const col = async () => (await conn).db.collection<Doc>("pos_sales");
  const strip = (d: Doc | null): PosSale | null => {
    if (!d) return null;
    const { _id, ...s } = d;
    void _id;
    return s;
  };
  const byKey = async (deviceId: string, key: string) => strip(await (await col()).findOne({ deviceId, key }));
  return {
    async complete(input) {
      const prior = await byKey(input.sale.deviceId, input.sale.key);
      if (prior) return { sale: prior, replay: true };
      const counter = seriesCounter(input.prefix, input.fy);
      const moves = checkMoves(saleBatchRef(input.sale.id), saleMoves(input.sale));
      const now = new Date(input.sale.createdAt);
      const c = await conn;
      try {
        const sale = await mongoTx(c, async (session) => {
          const shifts = c.db.collection<ShiftDoc>("pos_shifts");
          // Touch the shift first: a parallel sale on this register write-conflicts and retries.
          const shift = await shifts.findOneAndUpdate({ _id: input.shift.id, status: "open" }, { $inc: { cashSales: input.shift.cashIn, sales: input.shift.amount, version: 1 } }, { session, returnDocument: "after" });
          if (!shift) throw new SaleShiftClosedError();
          const levels = c.db.collection<LevelDoc>("stock_levels");
          const movements = c.db.collection<MoveDoc>("stock_movements");
          for (const [i, m] of moves.entries()) {
            const id = levelKey(m.locationCode, m.productId, m.size);
            const d = await levels.findOneAndUpdate({ _id: id }, { $setOnInsert: { location_code: m.locationCode, product_id: m.productId, size: m.size, on_hand: 0 }, $inc: { v: 1 } }, { upsert: true, session, returnDocument: "after" });
            const onHand = d?.on_hand ?? 0;
            if (onHand + m.delta < 0) throw new StockError("below_zero", `Only ${onHand} of ${m.productId} size ${m.size} in this store`);
            await levels.updateOne({ _id: id }, { $set: { on_hand: onHand + m.delta } }, { session });
            await movements.insertOne({ _id: moveRef(saleBatchRef(input.sale.id), i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: onHand + m.delta, reason: "sale", actor: input.sale.cashierId, note: saleMoveNote(input.sale), created_at: now }, { session });
          }
          const ctr = await c.db.collection<{ _id: string; value: number }>("counters").findOneAndUpdate({ _id: counter }, { $inc: { value: 1 } }, { upsert: true, session, returnDocument: "after" });
          const sale: PosSale = { ...input.sale, number: formatDocumentNumber(input.prefix, input.fy, ctr!.value) };
          await c.db.collection<Doc>("pos_sales").insertOne({ ...sale, _id: sale.id }, { session });
          return sale;
        });
        return { sale, replay: false };
      } catch (e) {
        if (isMongoDuplicate(e)) {
          const won = await byKey(input.sale.deviceId, input.sale.key);
          if (won) return { sale: won, replay: true };
        }
        throw e;
      }
    },
    get: async (id) => strip(await (await col()).findOne({ _id: id })),
    byKey,
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.shiftId) f.shiftId = q.shiftId;
      if (q.from || q.to) f.businessDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
      return (await (await col()).find(f).sort({ createdAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip(d)!);
    },
  };
}
