import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useAsync } from "../lib/hooks";
import { date, money, moneyShort, num, PERIOD_LABEL, signedMoney, todayIso, TX_COLOR, TX_LABEL } from "../lib/format";
import { FlowChart, Legend } from "../components/charts";
import { TransactionFormModal } from "../components/TransactionForm";
import { Button, Empty, ErrorBanner, H2, PageHeader, Panel, Select, useToast } from "../components/ui";
import type { Period, TxCursor, TxKind } from "../types";

const PAGE = 50;
const TABS: { id: TxKind | null; label: string }[] = [
  { id: null, label: "Todas" },
  { id: "compra", label: "Compras" },
  { id: "venta", label: "Ventas" },
  { id: "cambio", label: "Cambios" },
];

export default function Economia() {
  const [period, setPeriod] = useState<Period>("12m");
  const [kind, setKind] = useState<TxKind | null>(null);
  const [cursors, setCursors] = useState<(TxCursor | null)[]>([null]);
  const [modal, setModal] = useState<{ txId?: number } | null>(null);
  const toast = useToast();

  useEffect(() => setCursors([null]), [period, kind]);
  const cursor = cursors[cursors.length - 1];
  const summary = useAsync(() => api.economySummary(period), [period]);
  const monthly = useAsync(() => api.economyMonthly(period), [period]);
  const top = useAsync(() => api.topValueCards(5), []);
  const page = useAsync(() => api.transactionsList(kind, period, cursor, PAGE), [kind, period, cursor]);
  const s = summary.data;
  const pageIdx = cursors.length - 1;
  const pages = Math.max(1, Math.ceil((page.data?.total ?? 0) / PAGE));
  const periodNote = period === "12m" ? "en los últimos 12 meses" : period === "year" ? "este año" : null;

  const kpis = s
    ? [
        {
          label: "Invertido",
          value: moneyShort(s.investedCents),
          note: periodNote ? `${money(s.investedPeriodCents)} ${periodNote}` : "compras y diferencias pagadas",
          color: "#EEF1F8",
        },
        {
          label: "Vendido",
          value: moneyShort(s.soldCents),
          note: periodNote ? `${money(s.soldPeriodCents)} ${periodNote}` : "ventas y diferencias cobradas",
          color: "#EEF1F8",
        },
        {
          label: "Valor estimado",
          value: moneyShort(s.valueCents),
          note: s.ownedCards ? `${num(s.valuedCards)} de ${num(s.ownedCards)} cartas valoradas` : "sin cartas en tu poder",
          color: "#EEF1F8",
        },
        {
          label: "Balance",
          value: `${s.balanceCents > 0 ? "+" : s.balanceCents < 0 ? "−" : ""}${moneyShort(Math.abs(s.balanceCents))}`,
          note: "Valor + vendido − invertido",
          color: s.balanceCents > 0 ? "#4CCB8F" : s.balanceCents < 0 ? "#FF9C8A" : "#EEF1F8",
        },
      ]
    : [];

  const exportCsv = async () => {
    const path = await save({ defaultPath: `transacciones-${todayIso()}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    try {
      const n = await api.transactionsExportCsv(path, period, kind);
      toast(`Exportadas ${n} transacciones`);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const empty = s && s.investedCents === 0 && s.soldCents === 0 && (page.data?.total ?? 0) === 0 && period === "all";
  const flows = monthly.data ?? [];
  const anyFlow = flows.some((m) => m.buyCents || m.sellCents);

  return (
    <>
      <PageHeader title="Economía" subtitle="Compras, ventas, cambios y valoraciones">
        <label className="flex items-center gap-2 text-sub">
          Periodo
          <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="w-auto">
            {(["12m", "year", "all"] as Period[]).map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABEL[p]}
              </option>
            ))}
          </Select>
        </label>
        <Button onClick={exportCsv} disabled={!page.data?.total}>
          Exportar CSV
        </Button>
        <Button variant="primary" onClick={() => setModal({})}>
          + Nueva transacción
        </Button>
      </PageHeader>
      <ErrorBanner error={summary.error ?? page.error ?? monthly.error} />

      <section aria-label="Indicadores" className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-4">
        {kpis.map((k) => (
          <div key={k.label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{k.label}</span>
            <span className="font-display text-[28px] font-bold" style={{ color: k.color }}>
              {k.value}
            </span>
            <span className="text-[13px] text-sub">{k.note}</span>
          </div>
        ))}
      </section>

      {empty && (
        <Empty title="Aún no hay movimientos">
          <span>
            Registra tus compras (también sobres y cajas), ventas y cambios para conocer lo invertido. Las valoraciones se añaden desde la ficha de
            cada carta y alimentan el valor estimado.
          </span>
        </Empty>
      )}

      <div className="flex flex-wrap gap-4">
        <Panel className="flex min-w-0 flex-[3_1_480px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <H2>{flows.length > 0 && flows[0].month.length === 4 ? "Compras y ventas por año" : "Compras y ventas por mes"}</H2>
            <Legend />
          </div>
          {anyFlow ? <FlowChart data={flows} /> : <span className="py-10 text-center text-sub">Sin compras ni ventas en este periodo.</span>}
        </Panel>

        <Panel className="flex min-w-0 flex-[2_1_320px] flex-col gap-2.5">
          <H2>Cartas de mayor valor</H2>
          {top.data && top.data.length === 0 && (
            <span className="text-sub">Aún no has valorado ninguna carta que tengas. Hazlo desde su ficha, en «Valoraciones».</span>
          )}
          {(top.data ?? []).map((t, i) => {
            const gain = t.costCents != null ? t.valueCents - t.costCents : null;
            return (
              <Link key={t.cardId} to={`/carta/${t.cardId}`} className="flex items-center gap-3 border-t border-line py-[9px] text-ink no-underline">
                <span className="w-5 flex-none font-display font-bold text-sub">{i + 1}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {t.name} · {t.cardType}
                  </span>
                  <span className="truncate text-xs text-sub">
                    {t.collection}
                    {t.copies > 1 ? ` · ×${t.copies}` : ""}
                  </span>
                </span>
                <span className="flex flex-col items-end">
                  <span className="font-display font-bold">{money(t.valueCents)}</span>
                  {gain != null && (
                    <span className="text-xs" style={{ color: gain >= 0 ? "#4CCB8F" : "#FF9C8A" }} title="Respecto a lo que te costó">
                      {signedMoney(gain)}
                    </span>
                  )}
                </span>
              </Link>
            );
          })}
        </Panel>
      </div>

      <section className="flex flex-col overflow-hidden rounded-xl border border-line bg-panel">
        <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
          <h2 className="m-0 flex-1 font-display text-[17px] font-bold">Transacciones</h2>
          <div role="group" aria-label="Tipo de transacción" className="flex flex-wrap gap-1.5">
            {TABS.map((t) => {
              const on = t.id === kind;
              return (
                <button
                  key={t.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setKind(t.id)}
                  className={`min-h-10 cursor-pointer rounded-lg border px-3.5 font-semibold ${on ? "border-garnet bg-garnet text-white" : "border-line2 bg-transparent text-soft"}`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="text-xs text-sub">
                <th className="px-5 py-2.5 font-semibold">Fecha</th>
                <th className="px-3 py-2.5 font-semibold">Tipo</th>
                <th className="px-3 py-2.5 font-semibold">Concepto</th>
                <th className="px-3 py-2.5 font-semibold">Contraparte</th>
                <th className="px-3 py-2.5 text-right font-semibold">Ejemplares</th>
                <th className="px-5 py-2.5 text-right font-semibold">Importe</th>
              </tr>
            </thead>
            <tbody>
              {page.data && page.data.items.length === 0 && (
                <tr className="border-t border-line">
                  <td colSpan={6} className="px-5 py-6 text-sub">
                    No hay transacciones {kind ? `de tipo ${TX_LABEL[kind].toLowerCase()} ` : ""}en este periodo.
                  </td>
                </tr>
              )}
              {(page.data?.items ?? []).map((x) => (
                <tr
                  key={x.id}
                  tabIndex={0}
                  onClick={() => setModal({ txId: x.id })}
                  onKeyDown={(e) => e.key === "Enter" && setModal({ txId: x.id })}
                  className="cursor-pointer border-t border-line hover:bg-chip/50 focus:bg-chip/50 focus:outline-none"
                  title="Ver o editar"
                >
                  <td className="px-5 py-3 whitespace-nowrap text-sub">{date(x.occurredAt)}</td>
                  <td className="px-3 py-3">
                    <span className="rounded-md bg-chip px-[9px] py-[3px] text-xs font-semibold" style={{ color: TX_COLOR[x.kind] }}>
                      {TX_LABEL[x.kind]}
                    </span>
                  </td>
                  <td className="px-3 py-3 font-medium">{x.concept ?? "—"}</td>
                  <td className="px-3 py-3 text-sub">{x.counterparty ?? "—"}</td>
                  <td className="px-3 py-3 text-right whitespace-nowrap">
                    {x.copiesIn + x.copiesOut === 0 ? (
                      <span className="text-mute">—</span>
                    ) : (
                      <>
                        {x.copiesIn > 0 && <span title="Entran">+{x.copiesIn}</span>}
                        {x.copiesIn > 0 && x.copiesOut > 0 && " / "}
                        {x.copiesOut > 0 && <span title="Salen">−{x.copiesOut}</span>}
                      </>
                    )}
                  </td>
                  <td
                    className="px-5 py-3 text-right font-display font-semibold whitespace-nowrap"
                    style={{ color: x.amountCents < 0 ? "#FF9C8A" : x.amountCents > 0 ? "#4CCB8F" : "#AEB8D0" }}
                  >
                    {signedMoney(x.amountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3 text-sub">
          <span>
            Página {pageIdx + 1} de {pages} · {num(page.data?.total ?? 0)} transacciones
          </span>
          <div className="flex gap-1.5">
            <Button disabled={pageIdx === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>
              Anterior
            </Button>
            <Button disabled={!page.data?.nextCursor} onClick={() => page.data?.nextCursor && setCursors((c) => [...c, page.data!.nextCursor])}>
              Siguiente
            </Button>
          </div>
        </div>
      </section>

      {modal && <TransactionFormModal txId={modal.txId} onClose={() => setModal(null)} />}
    </>
  );
}
