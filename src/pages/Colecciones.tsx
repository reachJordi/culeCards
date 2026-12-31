import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { fold, num, pct } from "../lib/format";
import { buildReport, collectionTarget, NO_SEASON } from "../lib/report";
import { CollectionCover } from "../components/CollectionCover";
import { SeriesManagerModal } from "../components/SeriesManager";
import { CollectionFormModal } from "../components/forms";
import { Button, Empty, ErrorBanner, PageHeader, ProgressBar, SearchBox, Select, useConfirm, useToast } from "../components/ui";
import type { Collection } from "../types";

type Estado = "" | "completas" | "en-curso";

export default function Colecciones() {
  const [params, setParams] = useSearchParams();
  const [modal, setModal] = useState<{ collection?: Collection } | null>(params.get("nueva") ? {} : null);
  const [managing, setManaging] = useState(false);
  const { data: cols, error } = useAsync(() => api.collectionsList(null), []);
  const { data: seasons } = useAsync(() => api.collectionSeasons(), []);
  const { data: publishers } = useAsync(() => api.publishersList(), []);
  const { data: series } = useAsync(() => api.seriesList(), []);

  // Filtros en la dirección (se conservan al volver desde una colección).
  const editorial = params.get("editorial") ?? "";
  const serie = params.get("serie") ?? "";
  const season = params.get("temporada") ?? "";
  const estado = (params.get("estado") ?? "") as Estado;
  const q = params.get("q") ?? "";
  // Cada palabra buscada debe aparecer en el nombre (sin tildes ni mayúsculas).
  const words = fold(q).split(/\s+/).filter(Boolean);
  const setFilter = (key: string, value: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value) n.set(key, value);
        else n.delete(key);
        n.delete("nueva");
        return n;
      },
      { replace: true },
    );
  const anyFilter = !!(editorial || serie || season || estado || words.length);
  const confirm = useConfirm();
  const toast = useToast();
  const { bump } = useDataVersion();

  const all = (cols ?? []).map((c) => {
    const target = collectionTarget(c);
    const done = target > 0 && c.owned >= target;
    return { ...c, target, done, p: pct(c.owned, target), key: fold(c.name) };
  });
  const rows = all.filter(
    (c) =>
      words.every((w) => c.key.includes(w)) &&
      (!editorial || String(c.publisherId) === editorial) &&
      (!serie || (serie === "sin" ? c.seriesId == null : String(c.seriesId) === serie)) &&
      (!season || (season === NO_SEASON ? !c.season : c.season === season)) &&
      (!estado || (estado === "completas" ? c.done : !c.done)),
  );
  const doneCount = rows.filter((r) => r.done).length;
  const counts = `${num(rows.length)}${anyFilter ? ` de ${num(all.length)}` : ""} colecciones · ${num(doneCount)} completas · ${num(rows.length - doneCount)} en curso`;
  // Con una temporada elegida, el mismo recuento que en Informes.
  const total = season && rows.length > 0 ? buildReport(rows).total : null;

  const remove = async (c: Collection) => {
    if (!(await confirm({ title: "Eliminar colección", message: `¿Eliminar «${c.name}»?`, confirm: "Eliminar", danger: true }))) return;
    try {
      await api.collectionDelete(c.id);
      bump();
      toast("Colección eliminada");
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const close = () => {
    setModal(null);
    if (params.get("nueva")) setFilter("nueva", "");
  };

  return (
    <>
      <PageHeader
        title={season ? `Colecciones ${season === NO_SEASON ? "sin temporada" : season}` : "Colecciones"}
        subtitle={
          total
            ? `${rows.length === 1 ? "1 colección" : `${num(rows.length)} colecciones`} · ${num(total.have)} de ${num(total.target)} cartas · ${total.missing ? `te faltan ${num(total.missing)}` : "completa"}`
            : counts
        }
      >
        {all.length > 0 && <SearchBox value={q} onChange={(v) => setFilter("q", v)} placeholder="Buscar colección por nombre…" />}
        <Button onClick={() => setManaging(true)}>Series…</Button>
        <Button variant="primary" onClick={() => setModal({})}>
          + Nueva colección
        </Button>
      </PageHeader>
      <ErrorBanner error={error} />

      {all.length > 0 && (
        <section aria-label="Filtros" className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-panel px-4 py-3">
          <label className="flex min-w-[170px] flex-1 flex-col gap-1">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Editorial</span>
            <Select value={editorial} onChange={(e) => setFilter("editorial", e.target.value)} className="min-h-10">
              <option value="">Todas</option>
              {(publishers ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex min-w-[170px] flex-1 flex-col gap-1">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Serie</span>
            <Select value={serie} onChange={(e) => setFilter("serie", e.target.value)} className="min-h-10">
              <option value="">Todas</option>
              {(series ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value="sin">Sin serie</option>
            </Select>
          </label>
          <label className="flex min-w-[150px] flex-1 flex-col gap-1">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Temporada</span>
            <Select value={season} onChange={(e) => setFilter("temporada", e.target.value)} className="min-h-10">
              <option value="">Todas</option>
              {(seasons ?? []).map((s) => (
                <option key={s}>{s}</option>
              ))}
              {(season === NO_SEASON || all.some((c) => !c.season)) && <option value={NO_SEASON}>Sin temporada</option>}
            </Select>
          </label>
          <label className="flex min-w-[150px] flex-1 flex-col gap-1">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Estado</span>
            <Select value={estado} onChange={(e) => setFilter("estado", e.target.value)} className="min-h-10">
              <option value="">Todos</option>
              <option value="completas">Completadas (100 %)</option>
              <option value="en-curso">En progreso</option>
            </Select>
          </label>
          {anyFilter && (
            <button
              type="button"
              className="min-h-10 cursor-pointer border-0 bg-transparent px-2 text-[13px] font-medium text-gold"
              onClick={() => setParams({}, { replace: true })}
            >
              Quitar filtros
            </button>
          )}
        </section>
      )}

      {all.length > 0 && rows.length === 0 && <div className="rounded-xl border border-dashed border-line2 px-5 py-6 text-sub">{words.length ? `Ninguna colección coincide con «${q.trim()}»${editorial || serie || season || estado ? " con estos filtros" : ""}.` : "Ninguna colección cumple estos filtros."}</div>}

      {cols && all.length === 0 && (
        <Empty title="Sin colecciones">
          <span>Una colección agrupa las cartas de una edición: editorial, temporada y tamaño oficial.</span>
          <Button variant="primary" onClick={() => setModal({})}>
            + Crear la primera
          </Button>
        </Empty>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
        {rows.map((c) => (
          <article key={c.id} className="flex flex-col gap-3.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
            <div className="flex items-start gap-3.5">
              <CollectionCover c={c} editable />
              <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <h2 className="m-0 font-display text-base leading-tight font-bold">{c.name}</h2>
                <span className="text-[13px] text-sub">
                  {c.publisher}
                  {c.series ? ` · ${c.series}` : ""}
                  {c.season ? ` · ${c.season}` : ""}
                </span>
              </div>
              <span
                className="flex-none rounded-md bg-chip px-[9px] py-[3px] text-[11px] font-semibold"
                style={{ color: c.done ? "#4CCB8F" : "#F2C230" }}
              >
                {c.done ? "Completa" : "En curso"}
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between gap-3">
                <span className="font-display text-xl font-bold">{c.p}%</span>
                <span className="self-end text-sub">
                  {num(c.owned)} de {c.target > 0 ? num(c.target) : "?"} cartas
                </span>
              </div>
              <ProgressBar value={c.p} color={c.done ? "#4CCB8F" : "#F2C230"} />
            </div>
            <div className="flex flex-wrap gap-4 border-t border-line pt-3 text-[13px]">
              <span>
                <span className="text-sub">Faltan</span> <strong>{num(Math.max(0, c.target - c.owned))}</strong>
              </span>
              <span>
                <span className="text-sub">Repetidas</span> <strong>{num(c.duplicates)}</strong>
              </span>
              <span className="flex-1 text-right">
                <span className="text-sub">En catálogo</span> <strong>{num(c.catalogCards)}</strong>
              </span>
            </div>
            <div className="flex gap-2">
              <Link to={`/biblioteca?coleccion=${c.id}`} className="flex-1">
                <Button className="w-full">Abrir colección</Button>
              </Link>
              <Button onClick={() => setModal({ collection: c })}>Editar</Button>
              {c.catalogCards === 0 && (
                <Button variant="danger" onClick={() => remove(c)} aria-label="Eliminar colección">
                  ✕
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>

      {modal && <CollectionFormModal collection={modal.collection} onClose={close} />}
      {managing && <SeriesManagerModal onClose={() => setManaging(false)} />}
    </>
  );
}
