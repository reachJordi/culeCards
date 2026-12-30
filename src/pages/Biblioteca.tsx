import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion, useDebounced } from "../lib/hooks";
import { num, todayIso } from "../lib/format";
import { usePhotoUrl } from "../lib/photos";
import { collectionName, collectionProgress } from "../lib/report";
import { CardFormModal } from "../components/forms";
import { QuickAddModal } from "../components/QuickAdd";
import { Button, CardThumb, Empty, ErrorBanner, PageHeader, ProgressBar, SearchBox, Select, TextInput, useToast } from "../components/ui";
import type { CardCursor, CardFilters, CardListItem, Condition, Facet, Facets, SortKey, Status } from "../types";

const PAGE = 60;

const TABS: { id: Status; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "tengo", label: "Las tengo" },
  { id: "rep", label: "Repetidas" },
  { id: "falta", label: "Me faltan" },
];

const SORTS: SortKey[] = ["recientes", "numero", "jugador"];

/** Lo que no cabe en la dirección: los cursores de las páginas recorridas y si hay que recuperar el desplazamiento. */
type LibraryState = { cursors?: (CardCursor | null)[]; restore?: boolean } | null;
/** Biblioteca desde la que se abrió una carta; la ficha la usa para volver al mismo sitio. */
export type LibraryOrigin = { search: string; state: LibraryState };

const FIRST_PAGE: (CardCursor | null)[] = [null];
/** Desplazamiento al abrir una carta, para recuperarlo al volver a la misma lista. */
let savedScroll: { key: string; top: number } | null = null;

export default function Biblioteca() {
  // Filtros, orden y vista viven en la dirección; la página, en el estado de la navegación.
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navType = useNavigationType();
  const navigate = useNavigate();
  const { version } = useDataVersion();
  const url = usePhotoUrl();

  const status: Status = TABS.find((t) => t.id === params.get("estado"))?.id ?? "todas";
  const view = params.get("vista") === "lista" ? "list" : "grid";
  const urlQ = params.get("q") ?? "";
  const seasons = params.getAll("temporada");
  const collectionKeys = params.getAll("coleccion");
  const publisherKeys = params.getAll("editorial");
  const cardTypes = params.getAll("tipo");
  const conditions = params.getAll("condicion");
  const playerId = params.get("jugador") ? Number(params.get("jugador")) : undefined;
  // Con una sola colección abierta, lo natural es seguir su numeración.
  const collectionId = collectionKeys.length === 1 ? Number(collectionKeys[0]) : undefined;
  const defaultSort: SortKey = collectionId ? "numero" : "recientes";
  const sort: SortKey = SORTS.find((k) => k === params.get("orden")) ?? defaultSort;
  const navState = location.state as LibraryState;
  const cursors = navState?.cursors ?? FIRST_PAGE;

  /** Cambia la dirección sin añadir entradas al historial. Vuelve a la primera página salvo con `keepPage`. */
  const patch = (fn: (p: URLSearchParams) => void, keepPage = false) => {
    const n = new URLSearchParams(params);
    fn(n);
    setParams(n, { replace: true, state: keepPage ? { cursors } : null });
  };
  const setParam = (key: string, value: string, keepPage = false) =>
    patch((p) => (value ? p.set(key, value) : p.delete(key)), keepPage);
  const toggleParam = (key: string, value: string) =>
    patch((p) => {
      const xs = p.getAll(key);
      p.delete(key);
      (xs.includes(value) ? xs.filter((x) => x !== value) : [...xs, value]).forEach((x) => p.append(key, x));
    });
  const goToPage = (next: (CardCursor | null)[]) => setParams(params, { replace: true, state: { cursors: next } });

  // El texto se escribe en local y pasa a la dirección con una pequeña espera.
  const [q, setQ] = useState(urlQ);
  const dq = useDebounced(q, 200);
  const syncedQ = useRef(urlQ);
  useEffect(() => {
    if (dq === syncedQ.current) return;
    syncedQ.current = dq;
    setParam("q", dq);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);
  useEffect(() => {
    // La dirección cambió desde fuera (por ejemplo, con el menú lateral).
    if (urlQ === syncedQ.current) return;
    syncedQ.current = urlQ;
    setQ(urlQ);
  }, [urlQ]);

  const [adding, setAdding] = useState(false);
  const [quick, setQuick] = useState(false);
  const collections = useAsync(() => api.collectionsList(), []);
  const current = collections.data?.find((c) => c.id === collectionId);
  const open = current && collectionProgress(current);
  const unlisted = open ? open.target - open.catalogCards : 0;

  const paramsKey = params.toString();
  const filters: CardFilters = useMemo(
    () => ({
      status,
      query: urlQ.trim() || undefined,
      seasons,
      collectionIds: collectionKeys.map(Number),
      publisherIds: publisherKeys.map(Number),
      cardTypes,
      conditions,
      playerId,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );
  const fkey = JSON.stringify(filters);

  const [items, setItems] = useState<CardListItem[] | null>(null);
  const [next, setNext] = useState<CardCursor | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [facets, setFacets] = useState<Facets | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([api.cardsCount(filters), api.cardsFacets(filters)])
      .then(([t, f]) => alive && (setTotal(t), setFacets(f)))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fkey, version]);

  const cursor = cursors[cursors.length - 1];
  const cursorKey = JSON.stringify(cursor);
  useEffect(() => {
    let alive = true;
    api
      .cardsList(filters, sort, cursor, PAGE)
      .then((p) => {
        if (!alive) return;
        // La página se quedó vacía (se borró su última carta): retroceder una.
        if (p.items.length === 0 && cursors.length > 1) return goToPage(cursors.slice(0, -1));
        setItems(p.items);
        setNext(p.nextCursor);
        setError(null);
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fkey, sort, cursorKey, version]);

  // Al volver de una carta, recuperar el desplazamiento cuando la lista ya está pintada.
  const listKey = `${paramsKey}|${cursorKey}`;
  const pendingScroll = useRef(
    savedScroll?.key === listKey && (navType === "POP" || navState?.restore) ? savedScroll.top : null,
  );
  useLayoutEffect(() => {
    if (!items || pendingScroll.current === null) return;
    document.getElementById("main")?.scrollTo(0, pendingScroll.current);
    pendingScroll.current = null;
  }, [items]);
  const rememberScroll = () => {
    savedScroll = { key: listKey, top: document.getElementById("main")?.scrollTop ?? 0 };
  };
  const cardState: { library: LibraryOrigin } = { library: { search: location.search, state: { cursors } } };

  // Marcar «la tengo»: de una en una o seleccionando varias (también de páginas distintas).
  const toast = useToast();
  const { bump } = useDataVersion();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [condition, setCondition] = useState<Condition>("Perfecta");
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setSelected(new Set()), [fkey]);
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    setPlace("");
    setCondition("Perfecta");
  };
  const toggle = (id: number) =>
    setSelected((xs) => {
      const n = new Set(xs);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const obtain = async (cardIds: number[], msg: (n: number) => string, extra?: { condition: Condition; location: string | null }) => {
    if (busy) return;
    setBusy(true);
    try {
      const done = await api.cardsObtain({ cardIds, condition: "Perfecta", location: null, ...extra, acquiredAt: todayIso() });
      bump();
      if (extra) stopSelecting();
      toast(msg(done.copyIds.length), "ok", {
        label: "Deshacer",
        run: () =>
          api
            .cardsObtainUndo(done)
            .then(() => (bump(), toast("Deshecho")))
            .catch((e) => toast(errorText(e), "error")),
      });
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const obtainOne = (c: CardListItem) => obtain([c.id], () => `Nº ${c.number} ${c.name}: ya la tienes`);
  const missingHere = (items ?? []).filter((c) => c.copies === 0);
  const allHere = missingHere.length > 0 && missingHere.every((c) => selected.has(c.id));
  const toggleAllHere = () =>
    setSelected((xs) => {
      const n = new Set(xs);
      missingHere.forEach((c) => (allHere ? n.delete(c.id) : n.add(c.id)));
      return n;
    });

  const pageIdx = cursors.length - 1;
  const from = pageIdx * PAGE + 1;
  const to = pageIdx * PAGE + (items?.length ?? 0);
  const hasFilters = seasons.length + collectionKeys.length + publisherKeys.length + cardTypes.length + conditions.length > 0 || !!playerId;

  const clear = () => patch((p) => ["temporada", "coleccion", "editorial", "tipo", "condicion", "jugador"].forEach((k) => p.delete(k)));

  const facetGroups: { title: string; param: string; list: Facet[]; selected: string[] }[] = facets
    ? [
        { title: "Temporada", param: "temporada", list: facets.seasons, selected: seasons },
        // Con muchas colecciones la lista solo es útil acotada: aparece al elegir temporada (o si ya hay una elegida).
        ...(seasons.length || collectionKeys.length
          ? [{ title: "Colección", param: "coleccion", list: facets.collections, selected: collectionKeys }]
          : []),
        { title: "Editorial", param: "editorial", list: facets.publishers, selected: publisherKeys },
        { title: "Tipo de carta", param: "tipo", list: facets.types, selected: cardTypes },
        { title: "Estado", param: "condicion", list: facets.conditions, selected: conditions },
      ]
    : [];

  return (
    <>
      <PageHeader
        title={open ? collectionName(open) : "Biblioteca"}
        subtitle={
          open
            ? open.missing > 0
              ? `${num(open.have)} de ${num(open.target)} cartas · ${open.p} % · te faltan ${num(open.missing)}`
              : `${num(open.have)} de ${num(open.target)} cartas · completa`
            : facets
              ? `${num(facets.status.todas)} cartas en el catálogo · ${num(facets.status.tengo)} en tu poder`
              : "…"
        }
      >
        <SearchBox value={q} onChange={setQ} placeholder="Buscar por jugador, número, colección…" />
        <Button onClick={() => setQuick(true)}>Alta rápida</Button>
        <Button variant="primary" onClick={() => setAdding(true)}>
          + Añadir carta
        </Button>
      </PageHeader>

      {open && open.target > 0 && (
        <div className="flex flex-col gap-3">
          <ProgressBar value={open.p} color={open.missing === 0 ? "#4CCB8F" : undefined} />
          {unlisted > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-dashed border-line2 px-4 py-2">
              <span className="text-soft">
                {unlisted === 1 ? "Queda 1 carta sin dar de alta" : `Quedan ${num(unlisted)} cartas sin dar de alta`}: no aparece{unlisted === 1 ? "" : "n"} en la
                lista de abajo.
              </span>
              <Button variant="ghost" onClick={() => setQuick(true)}>
                Darla{unlisted === 1 ? "" : "s"} de alta
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Estado en la colección" className="flex flex-wrap gap-1.5 rounded-xl border border-line bg-panel p-1">
          {TABS.map((t) => {
            const on = t.id === status;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => setParam("estado", t.id === "todas" ? "" : t.id)}
                className={`min-h-10 cursor-pointer rounded-lg border-0 px-3.5 font-semibold ${on ? "bg-garnet text-white" : "bg-transparent text-soft hover:bg-chip"}`}
              >
                {t.label} <span className="font-normal">{facets ? num(facets.status[t.id]) : ""}</span>
              </button>
            );
          })}
        </div>
        <span className="flex-1" />
        <Button aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
          {selecting ? "Cancelar selección" : "Seleccionar"}
        </Button>
        <label className="flex items-center gap-2 text-sub">
          Ordenar
          <Select value={sort} onChange={(e) => setParam("orden", e.target.value === defaultSort ? "" : e.target.value)} className="w-auto bg-panel">
            <option value="recientes">Añadidas recientemente</option>
            <option value="numero">Número de carta</option>
            <option value="jugador">Jugador (A–Z)</option>
          </Select>
        </label>
        <div role="group" aria-label="Vista" className="flex gap-1 rounded-xl border border-line bg-panel p-1">
          {(["grid", "list"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              aria-label={v === "grid" ? "Vista de cuadrícula" : "Vista de lista"}
              onClick={() => setParam("vista", v === "list" ? "lista" : "", true)}
              className={`size-10 cursor-pointer rounded-lg border-0 ${view === v ? "bg-sel text-white" : "bg-transparent text-sub"}`}
            >
              <svg aria-hidden viewBox="0 0 24 24" className="mx-auto size-[18px] fill-none stroke-current" strokeWidth={1.8} strokeLinecap="round">
                <path d={v === "grid" ? "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" : "M4 6h16M4 12h16M4 18h16"} />
              </svg>
            </button>
          ))}
        </div>
      </div>

      <ErrorBanner error={error} />

      {selecting && (
        <div
          role="region"
          aria-label="Selección"
          className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-line2 bg-panel px-4 py-3"
        >
          <span aria-live="polite" className="font-semibold">
            {selected.size === 0 ? "Elige las cartas que has conseguido" : selected.size === 1 ? "1 seleccionada" : `${num(selected.size)} seleccionadas`}
          </span>
          <Button variant="ghost" disabled={missingHere.length === 0} onClick={toggleAllHere}>
            {allHere ? "Quitar las de esta página" : "Todas las que faltan en esta página"}
          </Button>
          <span className="flex-1" />
          <Select aria-label="Estado de las cartas" value={condition} onChange={(e) => setCondition(e.target.value as Condition)} className="w-auto">
            <option>Perfecta</option>
            <option>Buena</option>
            <option>Con defectos</option>
          </Select>
          <TextInput aria-label="Ubicación" placeholder="Ubicación (opcional)" value={place} onChange={(e) => setPlace(e.target.value)} className="w-[190px]" />
          <Button
            variant="primary"
            disabled={selected.size === 0 || busy}
            onClick={() =>
              obtain([...selected], (n) => (n === 1 ? "1 carta marcada: ya la tienes" : `${num(n)} cartas marcadas: ya las tienes`), {
                condition,
                location: place.trim() || null,
              })
            }
          >
            Las tengo
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-start gap-5">
        <aside aria-label="Filtros" className="flex max-w-[260px] min-w-[200px] flex-1 flex-col gap-[18px] rounded-xl border border-line bg-panel p-[18px]">
          <div className="flex items-baseline justify-between">
            <h2 className="m-0 font-display text-[15px] font-bold">Filtros</h2>
            {hasFilters && (
              <button type="button" onClick={clear} className="min-h-8 cursor-pointer border-0 bg-transparent text-[13px] text-gold">
                Limpiar
              </button>
            )}
          </div>
          {playerId && (
            <div className="rounded-lg bg-chip px-3 py-2 text-[13px]">Filtrando por un jugador · <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-gold" onClick={() => setParam("jugador", "")}>quitar</button></div>
          )}
          {facetGroups.map((g) => (
            <FacetGroup key={g.param} title={g.title} list={g.list} selected={g.selected} onToggle={(k) => toggleParam(g.param, k)} />
          ))}
        </aside>

        <section aria-label="Cartas" className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
          {items && items.length === 0 && (
            <Empty title={facets?.status.todas === 0 && !urlQ ? "Aún no hay cartas" : "Sin resultados"}>
              {facets?.status.todas === 0 && !urlQ ? (
                <Button variant="primary" onClick={() => setAdding(true)}>
                  + Añadir la primera carta
                </Button>
              ) : (
                <span>Prueba con otra búsqueda o quita algún filtro.</span>
              )}
            </Empty>
          )}

          {view === "grid" ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-[18px]">
              {(items ?? []).map((c) => {
                const face = (
                  <>
                  <CardThumb
                    src={url(c.cover)}
                    id={c.id}
                    name={c.name}
                    number={c.number}
                    footer={c.collection}
                    missing={c.copies === 0}
                    badge={c.copies === 0 ? (c.wanted ? "★ Busco" : "Falta") : `×${c.copies}`}
                    badgeColor={c.copies === 0 ? (c.wanted ? "#F2C230" : "#FF9C8A") : c.copies > 1 ? "#F2C230" : "#EEF1F8"}
                  />
                  <div className="flex flex-col gap-px">
                    <span className="leading-tight font-semibold">{c.name}</span>
                    <span className="text-xs text-sub">
                      {c.cover && `Nº ${c.number} · `}
                      {c.cardType} · {c.season ?? c.publisher}
                    </span>
                  </div>
                  </>
                );
                if (selecting) {
                  const on = selected.has(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-pressed={on}
                      disabled={c.copies > 0}
                      title={c.copies > 0 ? "Ya la tienes" : undefined}
                      onClick={() => toggle(c.id)}
                      className={`flex cursor-pointer flex-col gap-2 rounded-lg border-0 bg-transparent p-0 text-left text-ink outline-offset-4 disabled:cursor-default disabled:opacity-35 ${on ? "outline-2 outline-gold" : ""}`}
                    >
                      {face}
                    </button>
                  );
                }
                return (
                  <div key={c.id} className="relative">
                    <Link to={`/carta/${c.id}`} state={cardState} onClick={rememberScroll} className="flex flex-col gap-2 text-ink no-underline">
                      {face}
                    </Link>
                    {c.copies === 0 && (
                      <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-[5/7] items-end justify-center pb-8">
                        <ObtainButton card={c} disabled={busy} onClick={() => obtainOne(c)} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            items &&
            items.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-line bg-panel">
                <table className="w-full min-w-[640px] border-collapse text-left">
                  <thead>
                    <tr className="text-xs text-sub">
                      <th className="px-4 py-3 font-semibold">Nº</th>
                      <th className="px-4 py-3 font-semibold">Carta</th>
                      <th className="px-4 py-3 font-semibold">Tipo</th>
                      <th className="px-4 py-3 font-semibold">Colección</th>
                      <th className="px-4 py-3 text-right font-semibold">Ejemplares</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => {
                          if (selecting) return c.copies === 0 && toggle(c.id);
                          rememberScroll();
                          navigate(`/carta/${c.id}`, { state: cardState });
                        }}
                        className="cursor-pointer border-t border-line hover:bg-chip"
                      >
                        <td className="px-4 py-3 font-display font-semibold">
                          {selecting && (
                            <input
                              type="checkbox"
                              aria-label={`Seleccionar Nº ${c.number} ${c.name}`}
                              checked={selected.has(c.id)}
                              disabled={c.copies > 0}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggle(c.id)}
                              className="mr-3 size-4 align-middle accent-gold"
                            />
                          )}
                          {c.number}
                        </td>
                        <td className="px-4 py-3 font-semibold">{c.name}</td>
                        <td className="px-4 py-3 text-sub">{c.cardType}</td>
                        <td className="px-4 py-3 text-sub">
                          {collectionName({ name: c.collection, season: c.season })}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold" style={{ color: c.copies === 0 ? "#FF9C8A" : c.copies > 1 ? "#F2C230" : undefined }}>
                          {c.copies === 0 && !selecting && (
                            <span className="mr-3">
                              <ObtainButton card={c} disabled={busy} onClick={() => obtainOne(c)} />
                            </span>
                          )}
                          {c.copies === 0 ? (c.wanted ? "★ Busco" : "Falta") : `×${c.copies}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {items && items.length > 0 && (
            <nav aria-label="Paginación" className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <span className="text-sub">
                Mostrando {num(from)}–{num(to)} de {total != null ? num(total) : "…"}
              </span>
              <div className="flex items-center gap-1.5">
                <Button disabled={pageIdx === 0} onClick={() => goToPage(cursors.slice(0, -1))}>
                  Anterior
                </Button>
                <span className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-garnet px-3 font-semibold text-white">
                  {pageIdx + 1}
                </span>
                <Button disabled={!next} onClick={() => next && goToPage([...cursors, next])}>
                  Siguiente
                </Button>
              </div>
            </nav>
          )}
        </section>
      </div>

      {adding && (
        <CardFormModal
          defaultCollectionId={collectionId}
          onClose={() => setAdding(false)}
        />
      )}
      {quick && <QuickAddModal defaultCollectionId={collectionId} onClose={() => setQuick(false)} />}
    </>
  );
}

/** Añade un ejemplar sin abrir la ficha. Va encima de un enlace o una fila que también responden al clic. */
function ObtainButton({ card, disabled, onClick }: { card: CardListItem; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={`Marcar como conseguida: Nº ${card.number} ${card.name}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="pointer-events-auto min-h-8 cursor-pointer rounded-lg border border-line2 bg-chip px-3 text-[13px] font-semibold text-ink hover:border-gold hover:text-gold"
    >
      ✓ La tengo
    </button>
  );
}

const FACET_PREVIEW = 10;

/** Grupo de casillas; si hay muchas opciones enseña las primeras y las marcadas, con un botón para ver el resto. */
function FacetGroup({ title, list, selected, onToggle }: { title: string; list: Facet[]; selected: string[]; onToggle: (k: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.filter((o, i) => i < FACET_PREVIEW || selected.includes(o.key));
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-sub uppercase">{title}</legend>
      {list.length === 0 && <span className="text-[13px] text-mute">—</span>}
      <div className={`flex flex-col gap-1 ${all ? "max-h-[420px] overflow-y-auto pr-1" : ""}`}>
        {shown.map((o) => (
          <label key={o.key} className="flex min-h-8 cursor-pointer items-center gap-2.5">
            <input type="checkbox" checked={selected.includes(o.key)} onChange={() => onToggle(o.key)} className="size-4 accent-gold" />
            <span className="min-w-0 flex-1 leading-tight">{o.label}</span>
            <span className="text-xs text-sub">{num(o.n)}</span>
          </label>
        ))}
      </div>
      {(all ? list.length > FACET_PREVIEW : shown.length < list.length) && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="min-h-8 cursor-pointer self-start border-0 bg-transparent p-0 text-[13px] text-gold"
        >
          {all ? "Ver menos" : `Ver las ${num(list.length)} opciones`}
        </button>
      )}
    </fieldset>
  );
}
