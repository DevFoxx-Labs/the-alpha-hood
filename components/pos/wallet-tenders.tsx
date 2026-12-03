"use client";

import { GiftIcon, SmartPhone01Icon } from "@hugeicons/core-free-icons";
import { useEffect, useState } from "react";
import { AButton, AIcon, AInput } from "@/components/admin/ui";
import { formatINR } from "@/lib/format";
import { api } from "./api";

/**
 * POS-PAY-05 in the Pay dialog: Hood Coins and store credit of the attached customer (they approve with a code on
 * their own phone, for this bill only) and a gift card (the 16-character code). The server checks every amount.
 */
export type WalletChoice = { coins: number; credit: number; giftCode: string; giftAmount: number; spendToken: string | null };
export const NO_WALLET: WalletChoice = { coins: 0, credit: 0, giftCode: "", giftAmount: 0, spendToken: null };

type Wallet = { member: boolean; coinsAvailable: number; coinsMax: number; storeCredit: number };

export function walletTenders(w: WalletChoice) {
  return [
    ...(w.coins > 0 ? [{ type: "coins", coins: w.coins }] : []),
    ...(w.credit > 0 ? [{ type: "store_credit", amount: w.credit }] : []),
    ...(w.giftCode && w.giftAmount > 0 ? [{ type: "gift_card", code: w.giftCode, amount: w.giftAmount }] : []),
  ];
}
export const walletTotal = (w: WalletChoice) => w.coins * 100 + w.credit + (w.giftCode ? w.giftAmount : 0);

export function WalletTenders({ customerToken, saleKey, quoteBody, value, onChange, onSessionEnd }: { customerToken: string | null; saleKey: string; quoteBody: Record<string, unknown>; value: WalletChoice; onChange: (w: WalletChoice) => void; onSessionEnd: () => void }) {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [challenge, setChallenge] = useState<{ challengeId: string; maskedPhone: string; demoCode?: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [giftOpen, setGiftOpen] = useState(Boolean(value.giftCode));
  const body = JSON.stringify(quoteBody);

  useEffect(() => {
    if (!customerToken) return;
    let stop = false;
    void api<{ wallet: Wallet }>("/api/pos/wallet", "POST", { ...(JSON.parse(body) as object), customer: customerToken }).then((r) => {
      if (stop) return;
      if (r.ok) setWallet(r.data.wallet);
      else if (r.status === 401) onSessionEnd();
    });
    return () => {
      stop = true;
    };
  }, [customerToken, body, onSessionEnd]);

  const fail = (r: { status: number; message: string }) => (r.status === 401 ? onSessionEnd() : setError(r.message));

  async function sendCode() {
    const r = await api<{ challengeId: string; maskedPhone: string; demoCode?: string }>("/api/pos/wallet/code", "POST", { customer: customerToken });
    if (!r.ok) return fail(r);
    setChallenge(r.data);
    setError(null);
  }
  async function verify() {
    if (!challenge) return;
    const r = await api<{ spendToken: string }>("/api/pos/wallet/verify", "POST", { customer: customerToken, challengeId: challenge.challengeId, code, key: saleKey });
    setCode("");
    if (!r.ok) return fail(r);
    onChange({ ...value, spendToken: r.data.spendToken });
    setChallenge(null);
    setError(null);
  }

  const canSpend = wallet && ((wallet.member && wallet.coinsMax > 0) || wallet.storeCredit > 0);
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      {customerToken && canSpend ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">Customer&apos;s balance</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {wallet.member && wallet.coinsMax > 0 ? (
              <label className="block space-y-1 text-sm">
                <span>Hood Coins (up to {wallet.coinsMax} of {wallet.coinsAvailable})</span>
                <AInput inputMode="numeric" maxLength={6} value={value.coins ? String(value.coins) : ""} onChange={(e) => onChange({ ...value, coins: Math.min(wallet.coinsMax, Number(e.target.value.replace(/\D/g, "") || 0)) })} />
              </label>
            ) : null}
            {wallet.storeCredit > 0 ? (
              <label className="block space-y-1 text-sm">
                <span>Store credit (₹, up to {formatINR(wallet.storeCredit)})</span>
                <AInput inputMode="numeric" maxLength={7} value={value.credit ? String(value.credit / 100) : ""} onChange={(e) => onChange({ ...value, credit: Math.min(wallet.storeCredit, Number(e.target.value.replace(/\D/g, "") || 0) * 100) })} />
              </label>
            ) : null}
          </div>
          {(value.coins > 0 || value.credit > 0) && !value.spendToken ? (
            challenge ? (
              <div className="flex flex-wrap items-end gap-2">
                <label className="block space-y-1 text-sm">
                  <span>Code sent to {challenge.maskedPhone}</span>
                  <AInput inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="w-32 font-mono" />
                </label>
                <AButton type="button" variant="outline" onClick={() => void verify()}>
                  Confirm
                </AButton>
                {challenge.demoCode ? <span className="text-xs text-muted-foreground">Demo SMS: {challenge.demoCode}</span> : null}
              </div>
            ) : (
              <AButton type="button" variant="outline" size="sm" onClick={() => void sendCode()}>
                <AIcon icon={SmartPhone01Icon} /> Customer approves on their phone
              </AButton>
            )
          ) : value.spendToken ? (
            <p className="text-sm text-muted-foreground">Approved by the customer for this bill.</p>
          ) : null}
        </div>
      ) : null}
      {giftOpen ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <AInput maxLength={19} placeholder="Gift card code" aria-label="Gift card code" value={value.giftCode} onChange={(e) => onChange({ ...value, giftCode: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16) })} className="font-mono uppercase" />
          <AInput inputMode="numeric" maxLength={6} placeholder="Amount ₹" aria-label="Gift card amount in rupees" value={value.giftAmount ? String(value.giftAmount / 100) : ""} onChange={(e) => onChange({ ...value, giftAmount: Number(e.target.value.replace(/\D/g, "") || 0) * 100 })} />
        </div>
      ) : (
        <AButton type="button" variant="ghost" size="sm" onClick={() => setGiftOpen(true)}>
          <AIcon icon={GiftIcon} /> Gift card
        </AButton>
      )}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
