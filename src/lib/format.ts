const nf = new Intl.NumberFormat("es-ES");
export const num = (n: number) => nf.format(n);

const df = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", year: "numeric" });
export function date(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  return isNaN(d.getTime()) ? iso : df.format(d).replace(".", "");
}

export function relDate(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const dayMs = 86400000;
  const diff = Math.floor(
    (new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / dayMs,
  );
  const time = d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  if (diff === 0) return `Hoy · ${time}`;
  if (diff === 1) return `Ayer · ${time}`;
  return date(iso);
}

export function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

const TONES = ["#A50044", "#004D98", "#263566", "#7A5A00"];
export const tone = (id: number) => TONES[Math.abs(id) % TONES.length];

export const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(".", ",")} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
  return `${(n / 1024 ** 3).toFixed(2).replace(".", ",")} GB`;
}

export const seasonShort = (season: string | null) => (season ? season.slice(2, 4) : "··");

export const DESTINATION_LABEL: Record<string, string> = {
  coleccion: "En colección",
  venta: "En venta",
  cambio: "Para cambio",
  reservada: "Reservada",
};

/** Céntimos → "12,50 €". */
export const money = (cents: number | null | undefined) =>
  cents == null ? "—" : `${(cents / 100).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true })} €`;

/** "12,50" → 1250; "" → null; inválido → undefined. */
export function parseEuros(s: string): number | null | undefined {
  const t = s.trim().replace(/€/g, "").replace(/\s/g, "");
  if (!t) return null;
  const v = Number(t.replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : undefined;
}

export const centsToInput = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));

export const DEST_COLOR: Record<string, string> = { venta: "#4CCB8F", cambio: "#7FB0FF", reservada: "#F2C230", coleccion: "#AEB8D0" };
export const DEST_SHORT: Record<string, string> = { venta: "En venta", cambio: "Para cambio", reservada: "Reservada", coleccion: "Sin asignar" };

export const todayIso = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Importe con signo explícito: "+18,50 €", "−42,00 €", "0,00 €". */
export const signedMoney = (cents: number) =>
  cents === 0 ? money(0) : `${cents > 0 ? "+" : "−"}${money(Math.abs(cents))}`;

/** Euros sin decimales para indicadores grandes: "18.420 €". */
export const moneyShort = (cents: number) =>
  `${Math.round(cents / 100).toLocaleString("es-ES", { useGrouping: true })} €`;

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** 'AAAA-MM' → 'nov'; 'AAAA' → 'AAAA'. */
export const monthLabel = (m: string) => (m.length === 4 ? m : MONTHS[Number(m.slice(5, 7)) - 1] ?? m);
/** 'AAAA-MM' → 'noviembre de 2026'. */
export const monthLong = (m: string) =>
  m.length === 4
    ? m
    : new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)
        .toLocaleDateString("es-ES", { month: "long", year: "numeric" })
        .replace(/^./, (c) => c.toUpperCase());

export const TX_LABEL: Record<string, string> = { compra: "Compra", venta: "Venta", cambio: "Cambio" };
export const TX_COLOR: Record<string, string> = { compra: "#FF9C8A", venta: "#4CCB8F", cambio: "#7FB0FF" };
export const PERIOD_LABEL: Record<string, string> = { "12m": "Últimos 12 meses", year: "Este año", all: "Todo el historial" };

const dtf = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** "13 nov 2026 · 09:12". */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const parts = dtf.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month").replace(".", "")} ${get("year")} · ${get("hour")}:${get("minute")}`;
}

export const BACKUP_KIND: Record<string, { label: string; color: string }> = {
  manual: { label: "Manual", color: "#7FB0FF" },
  automatica: { label: "Automática", color: "#AEB8D0" },
  antes_actualizar: { label: "Antes de actualizar", color: "#F2C230" },
  antes_restaurar: { label: "Antes de restaurar", color: "#F2C230" },
  exportacion: { label: "Exportación", color: "#4CCB8F" },
  desconocida: { label: "No válida", color: "#FF9C8A" },
};

/** Texto para comparar en búsquedas: sin tildes ni mayúsculas. */
export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
