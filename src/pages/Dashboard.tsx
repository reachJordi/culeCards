import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAsync } from "../lib/hooks";
import { money, moneyShort, monthLong, num, pct, relDate, signedMoney } from "../lib/format";
import { ValueChart } from "../components/charts";
import { CollectionCover } from "../components/CollectionCover";
import { usePhotoUrl } from "../lib/photos";
import { buildReport, collectionName, collectionTarget, seasonLabel, seasonLink } from "../lib/report";
import { CardFormModal } from "../components/forms";
import { Button, CardThumb, Empty, ErrorBanner, H2, PageHeader, Panel, ProgressBar, SearchBox } from "../components/ui";

const KIND: Record<string, { label: string; color: string }> = {
  created: { label: "Alta", color: "#4CCB8F" },
  updated: { label: "Edición", color: "#AEB8D0" },
  copy_added: { label: "Ejemplar", color: "#F2C230" },
  copy_updated: { label: "Ejemplar", color: "#AEB8D0" },
  copy_disposed: { label: "Baja", color: "#FF9C8A" },
  copy_deleted: { label: "Borrado", color: "#FF9C8A" },
  photo_added: { label: "Foto", color: "#5B8DEF" },
  photo_removed: { label: "Foto", color: "#AEB8D0" },
  want_added: { label: "Wantlist", color: "#F2C230" },
  want_removed: { label: "Wantlist", color: "#AEB8D0" },
  want_fulfilled: { label: "Conseguida", color: "#4CCB8F" },
  tx_compra: { label: "Compra", color: "#FF9C8A" },
  tx_venta: { label: "Venta", color: "#4CCB8F" },
  tx_cambio: { label: "Cambio", color: "#7FB0FF" },
  tx_updated: { label: "Economía", color: "#AEB8D0" },
  tx_deleted: { label: "Economía", color: "#FF9C8A" },
  valued: { label: "Valoración", color: "#F2C230" },
  valuation_removed: { label: "Valoración", color: "#AEB8D0" },
  backup: { label: "Copia", color: "#4CCB8F" },
  restore: { label: "Restaurado", color: "#F2C230" },
  backup_failed: { label: "Copia", color: "#FF9C8A" },
  import: { label: "Importación", color: "#4CCB8F" },
  custom_updated: { label: "Edición", color: "#AEB8D0" },
};

export default function Dashboard() {
  const navigate = useNavigate();
  const url = usePhotoUrl();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const summary = useAsync(() => api.dashboardSummary(), []);
  const cols = useAsync(() => api.collectionsList(), []);
  const recent = useAsync(() => api.recentCards(6), []);
  const activity = useAsync(() => api.recentActivity(6), []);
  const eco = useAsync(() => api.economySummary("12m"), []);
  const series = useAsync(() => api.valueSeries(12), []);
  const s = summary.data;
  const e = eco.data;
  const pts = series.data ?? [];
  const prev = pts.length > 1 ? pts[pts.length - 2] : null;
  const delta = prev ? pts[pts.length - 1].valueCents - prev.valueCents : null;

  const report = cols.data ? buildReport(cols.data) : null;
  // Sin compras, ventas ni valoraciones, los importes solo enseñarían ceros: se muestra el progreso.
  const hasMoney = !!e && (e.investedCents > 0 || e.soldCents > 0 || e.valuedCards > 0 || pts.some((x) => x.valueCents > 0));

  const withCards = (cols.data ?? []).map((c) => ({ ...c, target: collectionTarget(c) })).filter((c) => c.target > 0);
  // Solo las que aún no están completas (mismo criterio que en Colecciones).
  const inProgress = withCards
    .filter((c) => c.owned < c.target)
    .sort((a, b) => pct(b.owned, b.target) - pct(a.owned, a.target))
    .slice(0, 5);

  const kpis = s && e && report
    ? [
        {
          label: "Cartas en colección",
          value: num(s.ownedCards),
          note: s.cardsThisMonth > 0 ? `+${num(s.cardsThisMonth)} añadidas este mes` : "Sin altas este mes",
          tone: s.cardsThisMonth > 0 ? "#4CCB8F" : "#AEB8D0",
        },
        {
          label: "Ejemplares",
          value: num(s.copies),
          note: `${num(s.duplicateCopies)} ${s.duplicateCopies === 1 ? "repetido" : "repetidos"} · te faltan ${num(report.total.missing)}`,
          tone: "#AEB8D0",
        },
        ...(hasMoney
          ? [
        {
          label: "Valor estimado",
          value: moneyShort(e.valueCents),
          note:
            delta != null && prev
              ? `${signedMoney(delta)} respecto a ${monthLong(prev.month).split(" ")[0].toLowerCase()}`
              : e.valuedCards
                ? `${num(e.valuedCards)} de ${num(e.ownedCards)} cartas valoradas`
                : "Sin valoraciones todavía",
          tone: delta != null && delta < 0 ? "#FF9C8A" : delta ? "#4CCB8F" : "#AEB8D0",
        },
        {
          label: "Invertido",
          value: moneyShort(e.investedCents),
          note: e.investedCents || e.soldCents ? `Balance ${signedMoney(e.balanceCents)}` : "Sin compras registradas",
          tone: "#F2C230",
        },
            ]
          : [
              {
                label: "Progreso total",
                value: `${report.total.p} %`,
                note: `${num(report.total.have)} de ${num(report.total.target)} cartas`,
                tone: "#AEB8D0",
              },
              {
                label: "Colecciones completas",
                value: num(report.total.done),
                note: `de ${num(report.total.collections)}`,
                tone: "#AEB8D0",
              },
            ]),
      ]
    : [];

  const search = () => q.trim() && navigate(`/biblioteca?q=${encodeURIComponent(q.trim())}`);

  return (
    <>
      <PageHeader title="Dashboard" subtitle="Resumen de tu colección">
        <SearchBox value={q} onChange={setQ} onEnter={search} placeholder="Buscar carta, jugador, colección…" />
        <Button variant="primary" onClick={() => setAdding(true)}>
          + Añadir carta
        </Button>
      </PageHeader>
      <ErrorBanner error={summary.error} />

      <section aria-label="Indicadores" className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-4">
        {kpis.map((k) => (
          <div key={k.label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{k.label}</span>
            <span className="font-display text-[30px] font-bold">{k.value}</span>
            <span className="text-[13px]" style={{ color: k.tone }}>
              {k.note}
            </span>
          </div>
        ))}
      </section>

      {s && s.catalogCards === 0 && (
        <Empty title="Tu colección está vacía">
          <span>Empieza creando una colección (editorial, temporada y tamaño) y después añade tus cartas.</span>
          <div className="flex gap-2">
            <Link to="/colecciones?nueva=1">
              <Button variant="primary">Crear colección</Button>
            </Link>
          </div>
        </Empty>
      )}

      <div className="flex flex-wrap gap-4">
        {e && !hasMoney && report && (
          <Panel className="flex min-w-0 flex-[3_1_480px] flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <H2>Progreso por temporada</H2>
              <Link to="/informes" className="link text-[13px] font-medium">
                {report.seasons.length > 8 ? `Ver las ${num(report.seasons.length)} temporadas` : "Ver informes"}
              </Link>
            </div>
            {report.seasons.length === 0 && <span className="text-sub">Aquí verás cuánto llevas de cada temporada.</span>}
            {report.seasons.slice(0, 8).map((x) => (
              <Link key={x.season} to={seasonLink(x)} className="flex items-center gap-3 text-ink no-underline">
                <span className="w-24 flex-none font-medium">{seasonLabel(x.season)}</span>
                <div className="flex-1">
                  <ProgressBar value={x.p} color={x.missing === 0 ? "#4CCB8F" : "#5B8DEF"} />
                </div>
                <span className="w-11 flex-none text-right text-[13px]">{x.p} %</span>
                <span className="w-24 flex-none text-right text-[13px] text-sub">{x.missing ? `faltan ${num(x.missing)}` : "completa"}</span>
              </Link>
            ))}
          </Panel>
        )}
        {hasMoney && (
        <Panel className="flex min-w-0 flex-[3_1_480px] flex-col gap-4">
          <div className="flex items-baseline justify-between gap-2">
            <H2>Valor estimado · últimos 12 meses</H2>
            <Link to="/economia" className="link text-[13px] font-medium">
              Ver economía
            </Link>
          </div>
          {pts.length > 0 ? (
            <ValueChart points={pts} />
          ) : (
            <span className="py-8 text-center text-sub">Valora tus cartas desde su ficha («+ Nueva valoración») para ver aquí la evolución del valor.</span>
          )}
          <span className="text-xs text-mute">Calculado a partir de tus valoraciones guardadas; no requiere Internet. Los meses cerrados no se recalculan.</span>
        </Panel>
        )}

        <Panel className="flex min-w-0 flex-[2_1_340px] flex-col gap-4">
          <div className="flex items-baseline justify-between gap-2">
            <H2>Colecciones en curso</H2>
            <Link to="/colecciones" className="link text-[13px] font-medium">
              Ver todas
            </Link>
          </div>
          {inProgress.length === 0 && (
            <span className="text-sub">{withCards.length ? "¡Todas tus colecciones están completas!" : "Sin colecciones con cartas todavía."}</span>
          )}
          {inProgress.map((c) => {
            const p = pct(c.owned, c.target);
            return (
              <Link key={c.id} to={`/biblioteca?coleccion=${c.id}`} className="flex items-center gap-3 text-ink no-underline">
                <CollectionCover c={c} size="sm" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex justify-between gap-3">
                    <span className="truncate font-medium">
                      {collectionName(c)}
                    </span>
                    <span className="whitespace-nowrap text-sub">
                      {num(c.owned)} / {num(c.target)}
                    </span>
                  </div>
                  <ProgressBar value={p} color={p >= 80 ? "#F2C230" : "#5B8DEF"} />
                </div>
              </Link>
            );
          })}
        </Panel>
      </div>

      <div className="flex flex-wrap gap-4">
        <Panel className="flex min-w-0 flex-[3_1_480px] flex-col gap-4">
          <div className="flex items-baseline justify-between gap-2">
            <H2>Últimas incorporaciones</H2>
            <Link to="/biblioteca" className="link text-[13px] font-medium">
              Ir a la biblioteca
            </Link>
          </div>
          {recent.data && recent.data.length === 0 && <span className="text-sub">Aún no hay cartas.</span>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-3.5">
            {(recent.data ?? []).map((c) => (
              <Link key={c.id} to={`/carta/${c.id}`} className="flex flex-col gap-2 text-ink no-underline">
                <CardThumb src={url(c.cover)} id={c.id} name={c.name} number={c.number} footer={c.collection} missing={c.copies === 0} />
                <span className="text-[13px] leading-tight font-medium">
                  {c.name} · {c.cardType}
                </span>
              </Link>
            ))}
          </div>
        </Panel>

        <Panel className="flex min-w-0 flex-[2_1_340px] flex-col gap-3">
        <H2>Actividad reciente</H2>
        {activity.data && activity.data.length === 0 && <span className="text-sub">Sin actividad todavía.</span>}
        {(activity.data ?? []).map((a) => {
          const k = KIND[a.action] ?? { label: "Sistema", color: "#AEB8D0" };
          const inner = (
            <>
              <span
                className="min-w-[72px] flex-none rounded-md bg-chip px-2 py-[3px] text-center text-[11px] font-semibold"
                style={{ color: k.color }}
              >
                {k.label}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">{a.text}</span>
                <span className="text-xs text-sub">{relDate(a.at)}</span>
              </span>
              {a.amountCents != null && (
                <span className="font-display text-sm font-semibold whitespace-nowrap" style={{ color: a.action === "valued" ? "#F2C230" : a.amountCents < 0 ? "#FF9C8A" : a.amountCents > 0 ? "#4CCB8F" : "#AEB8D0" }}>
                  {a.action === "valued" ? money(a.amountCents) : signedMoney(a.amountCents)}
                </span>
              )}
            </>
          );
          const to = a.entity === "card" && a.entityId ? `/carta/${a.entityId}` : a.entity === "transaction" ? "/economia" : null;
          return to ? (
            <Link key={a.id} to={to} className="flex items-center gap-3 border-t border-line py-2.5 text-ink no-underline">
              {inner}
            </Link>
          ) : (
            <div key={a.id} className="flex items-center gap-3 border-t border-line py-2.5">
              {inner}
            </div>
          );
        })}
        </Panel>
      </div>

      {adding && <CardFormModal onClose={() => setAdding(false)} onSaved={(id) => navigate(`/carta/${id}`)} />}
    </>
  );
}
