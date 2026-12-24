import { useState } from "react";
import { money, monthLabel, monthLong } from "../lib/format";
import type { MonthFlow, ValuePoint } from "../types";

// Colores validados contra la superficie oscura del panel (#131A2E): banda de luminosidad,
// separación para daltonismo y contraste ≥ 3:1.
export const BUY_COLOR = "#5B8DEF";
export const SELL_COLOR = "#B48C18";
const VALUE_COLOR = "#5B8DEF";
const VALUE_LIVE = "#B48C18";

function Tooltip({ children, x }: { children: React.ReactNode; x: number }) {
  // x en porcentaje del ancho del gráfico; se recoloca en los bordes para no salirse.
  const style: React.CSSProperties =
    x < 15 ? { left: 0 } : x > 85 ? { right: 0 } : { left: `${x}%`, transform: "translateX(-50%)" };
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute top-0 z-10 flex min-w-[150px] flex-col gap-1 rounded-lg border border-line2 bg-[#0E1428] px-3 py-2 text-[13px] shadow-lg"
      style={style}
    >
      {children}
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <span aria-hidden className="inline-block size-2.5 flex-none rounded-[3px]" style={{ background: color }} />;
}

/** Barras agrupadas de compras y ventas por mes (o por año). */
export function FlowChart({ data, height = 190 }: { data: MonthFlow[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => Math.max(d.buyCents, d.sellCents)));
  const plot = height - 24;
  const h = hover != null ? data[hover] : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div className="mb-1 text-[11px] text-mute">{money(max)}</div>
        <div
          role="img"
          aria-label="Gráfico de barras de compras y ventas por periodo; los valores están en la tabla siguiente."
          className="flex items-end gap-[6px] border-b border-line2"
          style={{ height: plot }}
        >
          {data.map((d, i) => (
            <div
              key={d.month}
              className={`flex h-full flex-1 cursor-default items-end justify-center gap-[2px] rounded-t-md ${hover === i ? "bg-white/[0.04]" : ""}`}
              onMouseEnter={() => setHover(i)}
            >
              <div className="max-w-[18px] flex-1 rounded-t" style={{ height: `${(d.buyCents / max) * 100}%`, background: BUY_COLOR, minHeight: d.buyCents ? 2 : 0 }} />
              <div className="max-w-[18px] flex-1 rounded-t" style={{ height: `${(d.sellCents / max) * 100}%`, background: SELL_COLOR, minHeight: d.sellCents ? 2 : 0 }} />
            </div>
          ))}
        </div>
        {h && (
          <Tooltip x={((hover! + 0.5) / data.length) * 100}>
            <strong>{monthLong(h.month)}</strong>
            <span className="flex items-center gap-2">
              <Swatch color={BUY_COLOR} /> Compras <span className="ml-auto font-semibold">{money(h.buyCents)}</span>
            </span>
            <span className="flex items-center gap-2">
              <Swatch color={SELL_COLOR} /> Ventas <span className="ml-auto font-semibold">{money(h.sellCents)}</span>
            </span>
            <span className="text-sub">
              {h.count} {h.count === 1 ? "transacción" : "transacciones"}
            </span>
          </Tooltip>
        )}
      </div>
      <div className="flex gap-[6px]">
        {data.map((d) => (
          <span key={d.month} className="flex-1 text-center text-[11px] text-sub">
            {monthLabel(d.month)}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Compras y ventas por periodo</caption>
        <thead>
          <tr>
            <th>Periodo</th>
            <th>Compras</th>
            <th>Ventas</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.month}>
              <td>{monthLong(d.month)}</td>
              <td>{money(d.buyCents)}</td>
              <td>{money(d.sellCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Evolución mensual del valor estimado; el mes en curso se resalta. */
export function ValueChart({ points, height = 200 }: { points: ValuePoint[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...points.map((p) => p.valueCents));
  const plot = height - 40;
  const h = hover != null ? points[hover] : null;
  const last = points[points.length - 1];
  return (
    <div className="flex flex-col gap-2">
      <div className="relative" onMouseLeave={() => setHover(null)}>
        <div
          role="img"
          aria-label={`Valor estimado por mes; ahora ${money(last?.valueCents ?? 0)}. Los valores están en la tabla siguiente.`}
          className="flex items-end gap-2.5 border-b border-line2 pt-6"
          style={{ height: plot + 24 }}
        >
          {points.map((p, i) => {
            const isLast = i === points.length - 1;
            return (
              <div key={p.month} className="relative flex h-full flex-1 cursor-default items-end justify-center" onMouseEnter={() => setHover(i)}>
                {isLast && hover == null && (
                  <span className="absolute -top-0.5 font-display text-xs font-semibold whitespace-nowrap text-ink" style={{ bottom: `calc(${(p.valueCents / max) * 100}% + 4px)`, top: "auto" }}>
                    {money(p.valueCents)}
                  </span>
                )}
                <div
                  className="w-full max-w-[34px] rounded-t transition-[filter]"
                  style={{
                    height: `${(p.valueCents / max) * 100}%`,
                    minHeight: p.valueCents ? 2 : 0,
                    background: p.live ? VALUE_LIVE : VALUE_COLOR,
                    filter: hover === i ? "brightness(1.25)" : undefined,
                  }}
                />
              </div>
            );
          })}
        </div>
        {h && (
          <Tooltip x={((hover! + 0.5) / points.length) * 100}>
            <strong>{monthLong(h.month)}</strong>
            <span className="font-display text-base font-bold">{money(h.valueCents)}</span>
            <span className="text-sub">
              {h.cards} cartas · {h.copies} ejemplares{h.live ? " · mes en curso" : ""}
            </span>
          </Tooltip>
        )}
      </div>
      <div className="flex gap-2.5">
        {points.map((p) => (
          <span key={p.month} className="flex-1 text-center text-[11px] text-sub">
            {monthLabel(p.month)}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Valor estimado por mes</caption>
        <thead>
          <tr>
            <th>Mes</th>
            <th>Valor</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.month}>
              <td>{monthLong(p.month)}</td>
              <td>{money(p.valueCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Legend() {
  return (
    <div className="flex gap-4 text-[13px]">
      <span className="inline-flex items-center gap-1.5">
        <Swatch color={BUY_COLOR} /> Compras
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Swatch color={SELL_COLOR} /> Ventas
      </span>
    </div>
  );
}
