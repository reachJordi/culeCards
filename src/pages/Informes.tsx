import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync } from "../lib/hooks";
import { date, num, todayIso } from "../lib/format";
import { buildReport, collectionLink, collectionName, seasonLabel, seasonLink } from "../lib/report";
import { CollectionCover } from "../components/CollectionCover";
import { Button, Empty, ErrorBanner, H2, PageHeader, Panel, ProgressBar, useToast } from "../components/ui";
import type { MissingCard } from "../types";

const PREVIEW = 10;
type Report = ReturnType<typeof buildReport>;
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

export default function Informes() {
  const { data: cols, error } = useAsync(() => api.collectionsList(), []);
  const navigate = useNavigate();
  const toast = useToast();
  const [withEmpty, setWithEmpty] = useState(false);
  const [all, setAll] = useState(false);
  const [printing, setPrinting] = useState<MissingCard[] | null>(null);
  const [busy, setBusy] = useState(false);

  // El informe se monta, se imprime y se retira al cerrar el diálogo de impresión.
  useEffect(() => {
    if (!printing) return;
    const title = document.title;
    document.title = `Informe Culé Cards ${todayIso()}`; // nombre propuesto para el PDF
    const done = () => setPrinting(null);
    window.addEventListener("afterprint", done);
    const t = setTimeout(() => window.print(), 50);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
      document.title = title;
    };
  }, [printing]);

  if (error) return <ErrorBanner error={error} />;
  if (!cols) return <span className="text-sub">Cargando…</span>;

  const r = buildReport(cols);
  const { total } = r;
  const unlisted = total.missing - total.missingInCatalog;
  const list = withEmpty ? r.pending : r.started;
  const shown = all ? list : list.slice(0, PREVIEW);
  const emptyCount = r.pending.length - r.started.length;

  const print = async () => {
    setBusy(true);
    try {
      setPrinting(await api.reportMissingCards());
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const kpis = [
    { label: "Progreso total", value: `${total.p} %`, note: `${num(total.have)} de ${num(total.target)} cartas` },
    {
      label: "Te faltan",
      value: num(total.missing),
      note: unlisted > 0 ? `${num(unlisted)} aún sin dar de alta en la app` : "todas están dadas de alta en la app",
    },
    { label: "Colecciones completas", value: num(total.done), note: `de ${num(total.collections)}` },
    { label: "Sin empezar", value: num(emptyCount), note: "colecciones sin ninguna carta tuya" },
  ];

  return (
    <>
      <PageHeader title="Informes" subtitle="Progreso de tu colección y cartas que te faltan">
        <Button variant="primary" disabled={busy || total.target === 0} onClick={print}>
          Imprimir o guardar PDF…
        </Button>
      </PageHeader>

      {total.target === 0 ? (
        <Empty title="Aún no hay datos para el informe">
          <span>Crea una colección indicando cuántas cartas tiene y añade las tuyas.</span>
          <Link to="/colecciones?nueva=1">
            <Button variant="primary">Crear colección</Button>
          </Link>
        </Empty>
      ) : (
        <>
          <section aria-label="Indicadores" className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-4">
            {kpis.map((k) => (
              <div key={k.label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
                <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{k.label}</span>
                <span className="font-display text-[28px] font-bold">{k.value}</span>
                <span className="text-[13px] text-sub">{k.note}</span>
              </div>
            ))}
          </section>

          <div className="flex flex-wrap items-start gap-4">
            <Panel className="flex min-w-0 flex-[3_1_480px] flex-col gap-3">
              <H2>Progreso por temporada</H2>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] border-collapse text-left">
                  <thead>
                    <tr className="text-xs text-sub">
                      <th className="py-2 pr-3 font-semibold">Temporada</th>
                      <th className="w-[35%] px-3 py-2 font-semibold">Progreso</th>
                      <th className="px-3 py-2 text-right font-semibold">Tienes</th>
                      <th className="px-3 py-2 text-right font-semibold">Faltan</th>
                      <th className="py-2 pl-3 text-right font-semibold">Completas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.seasons.map((s) => (
                      <tr key={s.season} onClick={() => navigate(seasonLink(s))} className="cursor-pointer border-t border-line hover:bg-chip/50">
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <Link to={seasonLink(s)} onClick={(e) => e.stopPropagation()} className="font-semibold text-ink no-underline">
                            {seasonLabel(s.season)}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-3">
                            <div className="flex-1">
                              <ProgressBar value={s.p} color={s.missing === 0 ? "#4CCB8F" : "#5B8DEF"} />
                            </div>
                            <span className="w-11 text-right text-[13px]">{s.p} %</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          {num(s.have)} <span className="text-sub">/ {num(s.target)}</span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold">{s.missing ? num(s.missing) : "—"}</td>
                        <td className="py-2.5 pl-3 text-right text-sub">
                          {s.done} / {s.collections}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>

            <Panel className="flex min-w-0 flex-[2_1_340px] flex-col gap-3">
              <H2>Qué completar primero</H2>
              <span className="text-[13px] text-sub">Las colecciones a las que menos les falta.</span>
              {emptyCount > 0 && (
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
                  <input type="checkbox" checked={withEmpty} onChange={(e) => setWithEmpty(e.target.checked)} className="size-4 accent-gold" />
                  Incluir las {num(emptyCount)} sin empezar
                </label>
              )}
              {list.length === 0 && <span className="text-sub">{r.pending.length ? "No hay colecciones a medias." : "¡Todas tus colecciones están completas!"}</span>}
              {shown.map((c) => (
                <Link key={c.id} to={collectionLink(c)} className="flex items-center gap-3 border-t border-line pt-3 text-ink no-underline">
                  <CollectionCover c={c} size="sm" />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex justify-between gap-3">
                      <span className="truncate font-medium">
                        {collectionName(c)}
                      </span>
                      <span className="font-semibold whitespace-nowrap">{c.missing === 1 ? "Falta 1" : `Faltan ${num(c.missing)}`}</span>
                    </div>
                    <ProgressBar value={c.p} color="#5B8DEF" />
                    <span className="text-xs text-sub">
                      {num(c.have)} de {num(c.target)}
                      {c.missing > c.missingInCatalog && ` · ${num(c.missing - c.missingInCatalog)} sin dar de alta`}
                    </span>
                  </div>
                </Link>
              ))}
              {list.length > PREVIEW && (
                <Button variant="ghost" onClick={() => setAll(!all)}>
                  {all ? "Ver menos" : `Ver las ${num(list.length)}`}
                </Button>
              )}
            </Panel>
          </div>
        </>
      )}

      {printing && createPortal(<PrintReport r={r} missing={printing} />, document.body)}
    </>
  );
}

/** Versión en papel: solo se ve al imprimir (reglas en index.css). */
function PrintReport({ r, missing }: { r: Report; missing: MissingCard[] }) {
  const { total } = r;
  const byCollection = new Map<number, MissingCard[]>();
  for (const m of missing) byCollection.set(m.collectionId, [...(byCollection.get(m.collectionId) ?? []), m]);
  // Las que no tienes empezadas ni dadas de alta no aportan una lista: van juntas al final.
  const detailed = r.pending.filter((c) => c.have > 0 || byCollection.has(c.id));
  const rest = r.pending.filter((c) => c.have === 0 && !byCollection.has(c.id));
  return (
    <div id="print-report">
      <h1>Culé Cards · Informe de la colección</h1>
      <p>
        {date(todayIso())} · Tienes <strong>{num(total.have)}</strong> de {num(total.target)} cartas ({total.p} %). Te faltan{" "}
        <strong>{num(total.missing)}</strong>. {plural(total.done, "colección completa", "colecciones completas")} de {num(total.collections)}.
      </p>

      <h2>Progreso por temporada</h2>
      <table>
        <thead>
          <tr>
            <th>Temporada</th>
            <th>Tienes</th>
            <th>Total</th>
            <th>Faltan</th>
            <th>Progreso</th>
            <th>Colecciones completas</th>
          </tr>
        </thead>
        <tbody>
          {r.seasons.map((s) => (
            <tr key={s.season}>
              <td>{seasonLabel(s.season)}</td>
              <td>{num(s.have)}</td>
              <td>{num(s.target)}</td>
              <td>{num(s.missing)}</td>
              <td>{s.p} %</td>
              <td>
                {s.done} de {s.collections}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {detailed.length > 0 && <h2>Cartas que faltan por colección</h2>}
      {detailed.map((c) => {
        const cards = byCollection.get(c.id) ?? [];
        const unlisted = c.missing - c.missingInCatalog;
        return (
          <section key={c.id}>
            <h3>
              {collectionName(c)} · {c.publisher} — {c.missing === 1 ? "falta 1" : `faltan ${num(c.missing)}`} de {num(c.target)}
            </h3>
            <p>
              {cards.map((m, i) => (
                <Fragment key={i}>
                  {i > 0 && " · "}
                  <span>
                    {m.number} {m.name}
                    {m.cardType === "Base" ? "" : ` (${m.cardType})`}
                  </span>
                </Fragment>
              ))}
              {unlisted > 0 && (
                <em>
                  {cards.length > 0 && " · "}
                  {cards.length > 0 ? "y " : ""}
                  {plural(unlisted, "carta sin dar de alta en la app", "cartas sin dar de alta en la app")}
                </em>
              )}
            </p>
          </section>
        );
      })}

      {rest.length > 0 && (
        <>
          <h2>Colecciones sin empezar</h2>
          <p>{rest.map((c) => `${collectionName(c)} (${num(c.target)})`).join(" · ")}</p>
        </>
      )}
    </div>
  );
}
