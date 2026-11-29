import { checkMoves, levelKey, moveRef, type StockLedger, type StockLevel, type StockMovement, StockError, type MoveReason } from "@/lib/stock/ledger";
import { type MongoConn, mongoTx } from "../mongo";
import { isUniqueViolation, type SqlDb, sqlTx, toIso } from "../sql";

/**
 * Store / outlet stock ledger on the own backend (INV-01). One transaction per batch: lock (or create) each level
 * in a fixed order, refuse the whole batch if any line would go below zero, then update levels + append movements.
 * The first movement's ref (`<batch>#0`) is the idempotency key: a retried batch hits the UNIQUE ref and is a no-op.
 */
class AlreadyApplied extends Error {}

export function createSqlStockLedger(db: SqlDb): StockLedger {
  return {
    async levels(q = {}) {
      let sel = db.selectFrom("stock_levels").selectAll();
      if (q.locationCodes) sel = q.locationCodes.length ? sel.where("location_code", "in", q.locationCodes) : sel.where("location_code", "=", "\u0000");
      if (q.productIds) sel = q.productIds.length ? sel.where("product_id", "in", q.productIds) : sel.where("product_id", "=", "\u0000");
      return (await sel.execute()).map((r): StockLevel => ({ locationCode: r.location_code, productId: r.product_id, size: r.size, onHand: Number(r.on_hand) }));
    },

    async apply(batchRef, moves, meta, now = new Date()) {
      const list = checkMoves(batchRef, moves);
      const note = meta.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
      // Missing level rows are created at 0 BEFORE the transaction (a duplicate-key error inside a PostgreSQL
      // transaction would abort it). An empty row changes no stock, so this needs no rollback.
      for (const m of list) {
        if (await db.selectFrom("stock_levels").select("on_hand").where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).executeTakeFirst()) continue;
        try {
          await db.insertInto("stock_levels").values({ location_code: m.locationCode, product_id: m.productId, size: m.size, on_hand: 0 }).execute();
        } catch (e) {
          if (!isUniqueViolation(e)) throw e; // created concurrently — fine
        }
      }
      try {
        await sqlTx(db, async (trx) => {
          if (await trx.selectFrom("stock_movements").select("ref").where("ref", "=", moveRef(batchRef, 0)).executeTakeFirst()) throw new AlreadyApplied();
          const after: number[] = [];
          for (const m of list) {
            const cur = await trx.selectFrom("stock_levels").select("on_hand").where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).forUpdate().executeTakeFirst();
            const onHand = Number(cur?.on_hand ?? 0);
            if (onHand + m.delta < 0) throw new StockError("below_zero", `Only ${onHand} of ${m.productId} ${m.size} at ${m.locationCode}`);
            after.push(onHand + m.delta);
          }
          for (const [i, m] of list.entries()) {
            await trx.updateTable("stock_levels").set({ on_hand: after[i] }).where("location_code", "=", m.locationCode).where("product_id", "=", m.productId).where("size", "=", m.size).execute();
            await trx
              .insertInto("stock_movements")
              .values({ ref: moveRef(batchRef, i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: after[i], reason: m.reason, actor: meta.actor, note, created_at: now })
              .execute();
          }
        });
        return true;
      } catch (e) {
        if (e instanceof AlreadyApplied) return false;
        if (isUniqueViolation(e)) return false; // a parallel retry of the same batch won the race
        throw e;
      }
    },

    async history(locationCode, productId, size, limit = 100) {
      const rows = await db
        .selectFrom("stock_movements")
        .selectAll()
        .where("location_code", "=", locationCode)
        .where("product_id", "=", productId)
        .where("size", "=", size)
        .orderBy("created_at", "desc")
        .orderBy("ref", "desc")
        .limit(Math.min(Math.max(limit, 1), 500))
        .execute();
      return rows.map(
        (r): StockMovement => ({
          ref: r.ref,
          locationCode: r.location_code,
          productId: r.product_id,
          size: r.size,
          delta: Number(r.delta),
          onHandAfter: Number(r.on_hand_after),
          reason: r.reason as MoveReason,
          actor: r.actor,
          note: r.note,
          createdAt: toIso(r.created_at),
        }),
      );
    },
  };
}

export function createMongoStockLedger(conn: Promise<MongoConn>): StockLedger {
  type LevelDoc = { _id: string; location_code: string; product_id: string; size: string; on_hand: number; v?: number };
  type MoveDoc = { _id: string; location_code: string; product_id: string; size: string; delta: number; on_hand_after: number; reason: string; actor: string | null; note: string; created_at: Date };
  return {
    async levels(q = {}) {
      const filter: Record<string, unknown> = {};
      if (q.locationCodes) filter.location_code = { $in: q.locationCodes };
      if (q.productIds) filter.product_id = { $in: q.productIds };
      return (await (await conn).db.collection<LevelDoc>("stock_levels").find(filter).toArray()).map((d) => ({ locationCode: d.location_code, productId: d.product_id, size: d.size, onHand: d.on_hand }));
    },

    async apply(batchRef, moves, meta, now = new Date()) {
      const list = checkMoves(batchRef, moves);
      const note = meta.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
      const c = await conn;
      try {
        await mongoTx(c, async (session) => {
          const levels = c.db.collection<LevelDoc>("stock_levels");
          const movements = c.db.collection<MoveDoc>("stock_movements");
          if (await movements.findOne({ _id: moveRef(batchRef, 0) }, { session })) throw new AlreadyApplied();
          const after: number[] = [];
          for (const m of list) {
            const id = levelKey(m.locationCode, m.productId, m.size);
            // Upsert + touch: a concurrent batch on the same level write-conflicts and retries.
            const d = await levels.findOneAndUpdate({ _id: id }, { $setOnInsert: { location_code: m.locationCode, product_id: m.productId, size: m.size, on_hand: 0 }, $inc: { v: 1 } }, { upsert: true, session, returnDocument: "after" });
            const onHand = d?.on_hand ?? 0;
            if (onHand + m.delta < 0) throw new StockError("below_zero", `Only ${onHand} of ${m.productId} ${m.size} at ${m.locationCode}`);
            after.push(onHand + m.delta);
          }
          for (const [i, m] of list.entries()) {
            await levels.updateOne({ _id: levelKey(m.locationCode, m.productId, m.size) }, { $set: { on_hand: after[i] } }, { session });
            await movements.insertOne({ _id: moveRef(batchRef, i), location_code: m.locationCode, product_id: m.productId, size: m.size, delta: m.delta, on_hand_after: after[i], reason: m.reason, actor: meta.actor, note, created_at: now }, { session });
          }
        });
        return true;
      } catch (e) {
        if (e instanceof AlreadyApplied) return false;
        if ((e as { code?: number }).code === 11000) return false;
        throw e;
      }
    },

    async history(locationCode, productId, size, limit = 100) {
      const docs = await (await conn).db
        .collection<MoveDoc>("stock_movements")
        .find({ location_code: locationCode, product_id: productId, size })
        .sort({ created_at: -1, _id: -1 })
        .limit(Math.min(Math.max(limit, 1), 500))
        .toArray();
      return docs.map((d) => ({ ref: d._id, locationCode: d.location_code, productId: d.product_id, size: d.size, delta: d.delta, onHandAfter: d.on_hand_after, reason: d.reason as MoveReason, actor: d.actor, note: d.note, createdAt: d.created_at.toISOString() }));
    },
  };
}
