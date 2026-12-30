import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode, ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from "react";
import { initials, tone } from "../lib/format";

// ---------- Botones ----------

type Variant = "primary" | "secondary" | "ghost" | "danger";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-gold text-[#1A1400] font-semibold hover:bg-gold2 border-0",
  secondary: "border border-line2 bg-panel text-ink font-medium hover:bg-chip",
  ghost: "border-0 bg-transparent text-gold font-medium hover:text-gold2",
  danger: "border border-[#5a2a3a] bg-transparent text-neg font-medium hover:bg-[#2a1520]",
};

export function Button({
  variant = "secondary",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-[10px] px-4 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${className}`}
    />
  );
}

// ---------- Cabecera de página ----------

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-4">
      <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
        <h1 className="m-0 font-display text-[28px] font-extrabold">{title}</h1>
        {subtitle && <span className="text-sub">{subtitle}</span>}
      </div>
      {children}
    </header>
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-xl border border-line bg-panel p-5 ${className}`}>{children}</section>;
}

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="m-0 font-display text-[17px] font-bold">{children}</h2>;
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  onEnter,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onEnter?: () => void;
  className?: string;
}) {
  return (
    <label
      className={`flex min-h-11 max-w-[380px] min-w-[240px] flex-1 items-center gap-2.5 rounded-[10px] border border-line2 bg-panel px-3.5 ${className}`}
    >
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-sub" strokeWidth={2} strokeLinecap="round">
        <path d="M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4" />
      </svg>
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onEnter?.()}
        className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-mute"
      />
    </label>
  );
}

export function ProgressBar({ value, color = "#F2C230" }: { value: number; color?: string }) {
  return (
    <div aria-hidden className="h-2 overflow-hidden rounded bg-line">
      <div className="h-full rounded" style={{ width: `${value}%`, background: color }} />
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line2 px-6 py-12 text-center">
      <span className="font-display text-lg font-bold">{title}</span>
      {children && <div className="flex max-w-md flex-col items-center gap-3 text-sub">{children}</div>}
    </div>
  );
}

export function ErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="rounded-[10px] border border-[#5a2a3a] bg-[#2a1520] px-4 py-3 text-neg">{error}</div>;
}

export function Chip({ children, gold = false }: { children: ReactNode; gold?: boolean }) {
  return (
    <span
      className={`rounded-md px-2.5 py-[3px] text-xs font-semibold ${gold ? "bg-gold text-[#1A1400]" : "bg-chip text-ink"}`}
    >
      {children}
    </span>
  );
}

// ---------- Carta (marcador sin foto) ----------

export function CardThumb({
  id,
  name,
  number,
  footer,
  missing = false,
  badge,
  badgeColor,
  size = "md",
  src,
}: {
  src?: string;
  id: number;
  name: string;
  number: string;
  footer?: string;
  missing?: boolean;
  badge?: string;
  badgeColor?: string;
  size?: "sm" | "md" | "lg";
}) {
  const big = size === "lg";
  if (src) {
    return (
      <div
        className="relative aspect-[5/7] overflow-hidden rounded-lg bg-bg"
        style={{ border: missing ? "1px dashed #5A6790" : "1px solid rgba(255,255,255,0.16)" }}
      >
        <img src={src} alt="" loading="lazy" decoding="async" className={`size-full object-cover ${missing ? "opacity-40 grayscale" : ""}`} />
        {badge && (
          <span
            className="absolute top-2 right-2 rounded-md bg-bg px-[7px] py-0.5 text-[11px] font-semibold"
            style={{ color: badgeColor ?? "#EEF1F8" }}
          >
            {badge}
          </span>
        )}
      </div>
    );
  }
  return (
    <div
      className={`relative flex aspect-[5/7] flex-col justify-between rounded-lg ${big ? "rounded-[14px] p-5" : size === "sm" ? "p-2" : "p-2.5"}`}
      style={{
        background: missing ? "#131A2E" : tone(id),
        border: missing ? "1px dashed #5A6790" : "1px solid rgba(255,255,255,0.16)",
      }}
    >
      <span className={`font-display font-semibold text-white ${big ? "text-base" : size === "sm" ? "text-[10px]" : "text-[11px]"}`}>
        Nº {number}
      </span>
      <span
        className={`self-center font-display font-extrabold ${big ? "text-[84px]" : size === "sm" ? "text-xl" : "text-[32px]"}`}
        style={{ color: missing ? "#8C97B3" : "#FFFFFF" }}
      >
        {initials(name)}
      </span>
      <span className={`truncate text-white ${big ? "text-[13px]" : "text-[10px]"}`}>{footer ?? ""}</span>
      {badge && (
        <span
          className="absolute top-2 right-2 rounded-md bg-bg px-[7px] py-0.5 text-[11px] font-semibold"
          style={{ color: badgeColor ?? "#EEF1F8" }}
        >
          {badge}
        </span>
      )}
    </div>
  );
}

// ---------- Formularios ----------

const inputBase =
  "min-h-11 rounded-[10px] border border-line2 bg-bg px-3 text-ink outline-none placeholder:text-mute focus:border-gold";
/** Ancho completo salvo que el llamante indique otro ancho (w-…). */
const withWidth = (extra?: string) => `${inputBase} ${/(^|\s)w-/.test(extra ?? "") ? "" : "w-full"} ${extra ?? ""}`;

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{label}</span>
      {children}
      {hint && <span className="text-xs text-mute">{hint}</span>}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={withWidth(props.className)} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={withWidth(props.className)} />;
}

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={3} {...props} className={withWidth(`py-2 ${props.className ?? ""}`)} />;
}

// ---------- Modal ----------

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 560,
  dirty,
  savedCount = 0,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** Si hay cambios sin guardar. Sin indicarlo, se detecta al escribir o elegir algo en un campo. */
  dirty?: boolean;
  /** Al aumentar, lo escrito hasta ahora se da por guardado (formularios que siguen abiertos tras guardar). */
  savedCount?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();
  const touched = useRef(false);
  useEffect(() => {
    touched.current = false;
  }, [savedCount]);

  /** Cierre accidental posible (clic fuera, Escape o ×): preguntar si se perdería algo. */
  const requestClose = async () => {
    if (dirty ?? touched.current) {
      const ok = await confirm({
        title: "¿Descartar los cambios?",
        message: "Hay cambios sin guardar en este formulario. Si lo cierras ahora, se perderán.",
        confirm: "Descartar",
        cancel: "Seguir editando",
        danger: true,
      });
      if (!ok) return;
    }
    onClose();
  };
  const requestCloseRef = useRef(requestClose);
  useEffect(() => {
    requestCloseRef.current = requestClose;
  });
  useEffect(() => {
    // Con varios diálogos abiertos, Escape cierra solo el de arriba (el último del documento).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== ref.current) return;
      e.preventDefault();
      requestCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    const before = document.activeElement as HTMLElement | null;
    // Sin campos (una confirmación), el foco pasa al diálogo: Intro no debe enviar el formulario de debajo.
    (ref.current?.querySelector<HTMLElement>("input, select, textarea") ?? ref.current)?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[rgba(5,8,18,0.72)] px-4 py-[8vh]"
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onInput={(e) => {
          const el = e.target as HTMLInputElement;
          // Ni los buscadores ni los campos de otro diálogo abierto encima cuentan como cambios.
          if (el.type !== "search" && el.closest('[role="dialog"]') === ref.current) touched.current = true;
        }}
        className="flex w-full flex-col gap-5 rounded-2xl border border-line bg-panel p-6 shadow-2xl outline-none"
        style={{ maxWidth: width }}
      >
        <div className="flex items-center justify-between gap-4">
          <h2 className="m-0 font-display text-xl font-bold">{title}</h2>
          <button
            type="button"
            aria-label="Cerrar"
            onClick={requestClose}
            className="size-9 cursor-pointer rounded-lg border-0 bg-transparent text-xl text-sub hover:bg-chip"
          >
            ×
          </button>
        </div>
        {children}
        {footer && <div className="flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- Confirmación ----------

type ConfirmOpts = { title: string; message: ReactNode; confirm?: string; cancel?: string; danger?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {state && (
        <Modal
          title={state.title}
          onClose={() => close(false)}
          width={460}
          footer={
            <>
              <Button onClick={() => close(false)}>{state.cancel ?? "Cancelar"}</Button>
              <Button variant={state.danger ? "danger" : "primary"} onClick={() => close(true)}>
                {state.confirm ?? "Aceptar"}
              </Button>
            </>
          }
        >
          <div className="text-soft">{state.message}</div>
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}

// ---------- Avisos ----------

type ToastAction = { label: string; run: () => void };
const ToastCtx = createContext<(msg: string, kind?: "ok" | "error", action?: ToastAction) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string; kind: "ok" | "error"; action?: ToastAction }[]>([]);
  const push = useCallback((msg: string, kind: "ok" | "error" = "ok", action?: ToastAction) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, msg, kind, action }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), action ? 10000 : kind === "error" ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed right-6 bottom-6 z-[60] flex flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div
            key={t.id}
            className={`flex items-center gap-4 rounded-[10px] border px-4 py-3 shadow-xl ${t.action ? "pointer-events-auto" : ""} ${t.kind === "error" ? "border-[#5a2a3a] bg-[#2a1520] text-neg" : "border-line2 bg-chip text-ink"}`}
          >
            {t.msg}
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  setItems((xs) => xs.filter((x) => x.id !== t.id));
                  t.action!.run();
                }}
                className="min-h-8 cursor-pointer border-0 bg-transparent p-0 font-semibold text-gold"
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function Avatar({ id, name, size = 34 }: { id: number; name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex flex-none items-center justify-center rounded-full font-display font-bold text-white"
      style={{ width: size, height: size, background: tone(id), fontSize: Math.round(size * 0.35) }}
    >
      {initials(name)}
    </span>
  );
}
