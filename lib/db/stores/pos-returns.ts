import { formatDocumentNumber, seriesCounter } from "@/lib/orders/document-series";
import { type PosReturnStore, ReturnBillError, returnBatchRef, returnMoves } from "@/lib/pos/return-store";
import type { PosReturn } from "@/lib/pos/return-types";
import type { PosSale } from "@/lib/pos/sale-types";
import type { Shift } from "@/lib/pos/shift-types";
import { checkMoves, levelKey, moveRef } from "@/lib/stock/ledger";
import { isMongoDuplicate, type MongoConn, mongoTx } from "../mongo";
import { fromJson, isUniqueViolation, type SqlDb, sqlTx } from "../sql";

/** POS-M3a returns on the own backend — see lib/pos/return-store.ts for the transaction. */
class Replay extends Error {
  constructor(public readonly ret: PosReturn) {
    super("replay");
  }
}

export function createSqlPosReturnStore(db: SqlDb): PosReturnStore {
  const view = (r: { doc: unknown }) => fromJson<PosReturn>(r.doc, null as unknown as PosReturn);
  const byKey = async (deviceId: string, key: string) => {
    const r = await db.selectFrom("pos_returns").select("doc").where("device_id", "=", deviceId).where("idem_key", "=", key).executeTakeFirst();
    return r ? view(r) : null;
  };
  return {
    async create(input) {
      const prior = await byKey(input.deviceId, input.key);
      if (prior) return { ret: prior, replay: true };
      const counter = seriesCounter(input.prefix, input.fy);
      // Rows the transaction will lock exist first (PostgreSQL aborts a transaction on a duplicate key).
      if (!(await db.selectFrom("counters").select("value").where("name", "=", counter).executeTakeFirst())) {
        try {
          await db.insertInto("counters").values({ name: counter, value: 0 }).execute();
        } catch (e) {
          if (!isUniqueViolation(e)) throw e;
        }
      }
      const pre = await db.selectFrom("pos_sales").select("doc").where("id", "=", input.saleId).executeTakeFirst();
      if (pre) {
        const s = fromJson<PosSale>(pre.doc, null as unknown as PosSale);
        for (const l of s.lines) {
          if (await db.selectFrom("stock_levels").select("on_hand").where("location_code", "=", s.storeCode).where("product_id", "=", l.productId).where("size", "=", l.size).executeTakeFirst()) continue;
          try {
            await db.insertInto("stock_levels").values({ location_code: s.storeCode, product_id: l.productId, size: l.size, on_hand: 0 }).execute();
          } catch (e) {
            if (!isUniqueViolation(e)) throw e;
          }
        }
      }
      try {
        const ret = await sqlTx(db, async (trx) => {
          const again = await trx.selectFrom("pos_returns").select("doc").where("device_id", "=", input.deviceId).where("idem_key", "=", input.key).executeTakeFirst();
          if (again) throw new Replay(view(again));
          const sr = await trx.selectFrom("pos_sales").select("doc").where("id", "=", input.saleId).forUpdate().executeTakeFirst();
          const sale = sr ? fromJson<PosSale>(sr.doc, null as unknown as PosSale) : null;
          if (!sale || sale.status !== "completed") throw new ReturnBillError("This bill can't take a return.");
          const sh = await trx.selectFrom("pos_shifts").select(["doc", "status", "version"]).where("id", "=", input.shiftId).forUpdate().executeTakeFirst();
          if (!sh || sh.status !== "open") throw new ReturnBillError("Open a shift first.");
          const b = input.build(sale);
          const now = new Date(b.ret.createdAt);
          const moves = returnMoves(b.ret);
          if (moves.length) {
            for (const [i, m] of checkMoves(returnBatchRef(b.ret.id), moves).entries()) {
              const cur = await trx.selectFrom("stock_levels").select("on_hand").where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).forUpdate().executeTakeFirst();
              const after = Number(cur?.on_hand ?? 0) + m.delta;
              await trx.updateTable("stock_levels").set({ on_hand: after }).where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).execute();
              await trx
                .insertInto("stock_movements")
                .values({ ref: moveRef(returnBatchRef(b.ret.id), i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: after, reason: "return", actor: b.ret.staffId, note: `POS return on ${sale.number}`, created_at: now })
                .execute();
            }
          }
          const c = await trx.selectFrom("counters").select("value").where("name", "=", counter).forUpdate().executeTakeFirst();
          const seq = Number(c?.value ?? 0) + 1;
          const number = formatDocumentNumber(input.prefix, input.fy, seq);
          await trx.updateTable("counters").set({ value: seq }).where("name", "=", counter).execute();
          const shift = fromJson<Shift>(sh.doc, null as unknown as Shift);
          const version = Number(sh.version) + 1;
          await trx
            .updateTable("pos_shifts")
            .set({ doc: JSON.stringify({ ...shift, cashRefunds: shift.cashRefunds + b.cashOut, version }), version })
            .where("id", "=", input.shiftId)
            .where("version", "=", Number(sh.version))
            .execute();
          await trx.updateTable("pos_sales").set({ doc: JSON.stringify({ ...sale, returned: b.returned, refundedTenders: b.refundedTenders }) }).where("id", "=", sale.id).execute();
          const ret: PosReturn = { ...b.ret, number };
          await trx
            .insertInto("pos_returns")
            .values({ id: ret.id, number, store_code: ret.storeCode, device_id: ret.deviceId, shift_id: ret.shiftId, sale_id: ret.saleId, idem_key: ret.key, business_date: ret.businessDate, created_at: now, amount: ret.totals.refunded, doc: JSON.stringify(ret) })
            .execute();
          return ret;
        });
        return { ret, replay: false };
      } catch (e) {
        if (e instanceof Replay) return { ret: e.ret, replay: true };
        if (isUniqueViolation(e)) {
          const won = await byKey(input.deviceId, input.key);
          if (won) return { ret: won, replay: true };
        }
        throw e;
      }
    },
    async get(id) {
      const r = await db.selectFrom("pos_returns").select("doc").where("id", "=", id).executeTakeFirst();
      return r ? view(r) : null;
    },
    byKey,
    async list(q) {
      let sel = db.selectFrom("pos_returns").select("doc");
      if (q.storeCode) sel = sel.where("store_code", "=", q.storeCode);
      if (q.saleId) sel = sel.where("sale_id", "=", q.saleId);
      if (q.shiftId) sel = sel.where("shift_id", "=", q.shiftId);
      if (q.from) sel = sel.where("business_date", ">=", q.from);
      if (q.to) sel = sel.where("business_date", "<=", q.to);
      return (await sel.orderBy("created_at", "desc").limit(Math.min(q.limit ?? 200, 1000)).execute()).map(view);
    },
    async setRefundStatus(id, paymentId, status) {
      await sqlTx(db, async (trx) => {
        const r = await trx.selectFrom("pos_returns").select("doc").where("id", "=", id).forUpdate().executeTakeFirst();
        if (!r) return;
        const ret = view(r);
        await trx.updateTable("pos_returns").set({ doc: JSON.stringify({ ...ret, refunds: ret.refunds.map((p) => (p.type === "upi_qr" && p.paymentId === paymentId ? { ...p, status } : p)) }) }).where("id", "=", id).execute();
      });
    },
  };
}

export function createMongoPosReturnStore(conn: Promise<MongoConn>): PosReturnStore {
  type Doc = PosReturn & { _id: string };
  type LevelDoc = { _id: string; location_code: string; product_id: string; size: string; on_hand: number; v?: number };
  type MoveDoc = { _id: string; location_code: string; product_id: string; size: string; delta: number; on_hand_after: number; reason: string; actor: string | null; note: string; created_at: Date };
  type SaleDoc = PosSale & { _id: string };
  type ShiftDoc = Shift & { _id: string };
  const col = async () => (await conn).db.collection<Doc>("pos_returns");
  const strip = (d: Doc | null): PosReturn | null => {
    if (!d) return null;
    const { _id, ...r } = d;
    void _id;
    return r;
  };
  const byKey = async (deviceId: string, key: string) => strip(await (await col()).findOne({ deviceId, key }));
  return {
    async create(input) {
      const prior = await byKey(input.deviceId, input.key);
      if (prior) return { ret: prior, replay: true };
      const counter = seriesCounter(input.prefix, input.fy);
      const c = await conn;
      try {
        const ret = await mongoTx(c, async (session) => {
          const sales = c.db.collection<SaleDoc>("pos_sales");
          // Touch the bill first: a parallel return of the same bill write-conflicts and retries on fresh data.
          const sd = await sales.findOneAndUpdate({ _id: input.saleId }, { $inc: { returnVersion: 1 } as never }, { session, returnDocument: "after" });
          if (!sd || sd.status !== "completed") throw new ReturnBillError("This bill can't take a return.");
          const { _id: _s, ...sale } = sd;
          void _s;
          const b = input.build(sale as PosSale);
          const shift = await c.db.collection<ShiftDoc>("pos_shifts").findOneAndUpdate({ _id: input.shiftId, status: "open" }, { $inc: { cashRefunds: b.cashOut, version: 1 } }, { session, returnDocument: "after" });
          if (!shift) throw new ReturnBillError("Open a shift first.");
          const now = new Date(b.ret.createdAt);
          const levels = c.db.collection<LevelDoc>("stock_levels");
          const movements = c.db.collection<MoveDoc>("stock_movements");
          const moves = returnMoves(b.ret);
          if (moves.length) {
            for (const [i, m] of checkMoves(returnBatchRef(b.ret.id), moves).entries()) {
              const id = levelKey(m.locationCode, m.productId, m.size);
              const d = await levels.findOneAndUpdate({ _id: id }, { $setOnInsert: { location_code: m.locationCode, product_id: m.productId, size: m.size }, $inc: { on_hand: m.delta, v: 1 } }, { upsert: true, session, returnDocument: "after" });
              await movements.insertOne({ _id: moveRef(returnBatchRef(b.ret.id), i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: d?.on_hand ?? m.delta, reason: "return", actor: b.ret.staffId, note: `POS return on ${sale.number}`, created_at: now }, { session });
            }
          }
          const ctr = await c.db.collection<{ _id: string; value: number }>("counters").findOneAndUpdate({ _id: counter }, { $inc: { value: 1 } }, { upsert: true, session, returnDocument: "after" });
          await sales.updateOne({ _id: input.saleId }, { $set: { returned: b.returned, refundedTenders: b.refundedTenders } }, { session });
          const ret: PosReturn = { ...b.ret, number: formatDocumentNumber(input.prefix, input.fy, ctr!.value) };
          await c.db.collection<Doc>("pos_returns").insertOne({ ...ret, _id: ret.id }, { session });
          return ret;
        });
        return { ret, replay: false };
      } catch (e) {
        if (isMongoDuplicate(e)) {
          const won = await byKey(input.deviceId, input.key);
          if (won) return { ret: won, replay: true };
        }
        throw e;
      }
    },
    get: async (id) => strip(await (await col()).findOne({ _id: id })),
    byKey,
    async list(q) {
      const f: Record<string, unknown> = {};
      if (q.storeCode) f.storeCode = q.storeCode;
      if (q.saleId) f.saleId = q.saleId;
      if (q.shiftId) f.shiftId = q.shiftId;
      if (q.from || q.to) f.businessDate = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
      return (await (await col()).find(f).sort({ createdAt: -1 }).limit(Math.min(q.limit ?? 200, 1000)).toArray()).map((d) => strip(d)!);
    },
    async setRefundStatus(id, paymentId, status) {
      await (await col()).updateOne({ _id: id, "refunds.paymentId": paymentId }, { $set: { "refunds.$.status": status } });
    },
  };
}
