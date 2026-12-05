"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";

/**
 * POS-NFR-05 Hindi labels on the register. A small dictionary for the words staff use all day (buttons, headings,
 * totals); each register remembers its choice (localStorage — a display preference, not personal data). Bills,
 * credit notes and messages from the server stay in English (tax documents). Translations to be checked by a native
 * speaker on the shop floor (owner task).
 */
export type Lang = "en" | "hi";

const HI: Record<string, string> = {
  Lock: "लॉक",
  "Clock in": "हाज़िरी लगाएँ",
  Out: "छुट्टी",
  "Customer screen": "ग्राहक स्क्रीन",
  "enter your PIN": "अपना PIN डालें",
  "Scan a tag or type a code": "टैग स्कैन करें या कोड लिखें",
  "Scan a tag to start a bill.": "बिल शुरू करने के लिए टैग स्कैन करें।",
  Total: "कुल",
  Pay: "भुगतान",
  "Clear bag": "बैग खाली करें",
  "items · GST included": "सामान · GST सहित",
  "You save": "आपकी बचत",
  "Add customer": "ग्राहक जोड़ें",
  "Business bill (GSTIN)": "व्यापारी बिल (GSTIN)",
  "Add a discount": "छूट जोड़ें",
  "Open a shift": "शिफ़्ट शुरू करें",
  "Shift open": "शिफ़्ट चालू है",
  "Close shift": "शिफ़्ट बंद करें",
  "X report": "X रिपोर्ट",
  Returns: "वापसी",
  "Return with a bill": "बिल से वापसी",
  "Online order": "ऑनलाइन ऑर्डर",
  Stock: "स्टॉक",
  Count: "गिनती",
  Found: "मिला",
  Damaged: "खराब",
  "Bank deposits": "बैंक जमा",
  "This shift's bills": "इस शिफ़्ट के बिल",
  "Complete sale": "बिक्री पूरी करें",
  "Print bill": "बिल प्रिंट करें",
  "Give change": "बाकी लौटाएँ",
  "Click & collect": "स्टोर से पिकअप",
  "Offline selling": "बिना इंटरनेट बिक्री",
};

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void } | null>(null);
const KEY = "ah-pos-lang";

export function PosLangProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("en");
  useEffect(() => {
    const id = setTimeout(() => {
      try {
        if (localStorage.getItem(KEY) === "hi") setLangState("hi");
      } catch {
        // storage blocked: stay in English
      }
    }, 0);
    return () => clearTimeout(id);
  }, []);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(KEY, l);
    } catch {
      // ignore
    }
  }, []);
  return <Ctx.Provider value={{ lang, setLang }}>{children}</Ctx.Provider>;
}

/** `t("Pay")` → "भुगतान" in Hindi; unknown keys fall back to English (never an empty label). */
export function useT() {
  const c = useContext(Ctx);
  const lang = c?.lang ?? "en";
  return useCallback((s: string) => (lang === "hi" ? (HI[s] ?? s) : s), [lang]);
}

export function LangToggle() {
  const c = useContext(Ctx);
  if (!c) return null;
  const next = c.lang === "hi" ? "en" : "hi";
  return (
    <button type="button" onClick={() => c.setLang(next)} className="h-8 rounded-md border border-border px-2 text-xs font-medium hover:bg-accent" aria-label={c.lang === "hi" ? "Switch the register to English" : "रजिस्टर हिंदी में करें"}>
      {c.lang === "hi" ? "EN" : "हिं"}
    </button>
  );
}

export const HINDI_KEYS = Object.keys(HI);
