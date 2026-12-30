import { collectionName } from "../lib/report";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { DEST_COLOR, DEST_SHORT, money, num, parseEuros, todayIso, tone } from "../lib/format";
import { usePhotoUrl } from "../lib/photos";
import { Button, Empty, ErrorBanner, PageHeader, Select, TextInput, useConfirm, useToast } from "../components/ui";
import { TransactionFormModal } from "../components/TransactionForm";
import type { OutLine } from "../components/TransactionForm";
import type { Destination, DuplicateRow, NameCursor } from "../types";

const PAGE = 50;

function rowValue(r: DuplicateRow) {
  return (r.askingCents ?? 0) * r.qty;
}

export default function Repetidas() {
  const [collectionId, setCollectionId] = useState<number | null>(null);
  const [cursors, setCursors] = useState<(NameCursor | null)[]>([null]);
  const [sel, setSel] = useState<Map<number, DuplicateRow>>(new Map());
  const [dest, setDest] = useState<Destination>("venta");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selling, setSelling] = useState<OutLine[] | null>(null);
  const url = usePhotoUrl();
  const toast = useToast();
  const confirm = useConfirm();
  const { bump } = useDataVersion();

  useEffect(() => {
    setCursors([null]);
    setSel(new Map());
  }, [collectionId]);
  const cursor = cursors[cursors.length - 1];
  const summary = useAsync(() => api.duplicatesSummary(collectionId), [collectionId]);
  const page = useAsync(() => api.duplicatesList(collectionId, cursor, PAGE), [collectionId, cursor]);
  const cols = useAsync(() => api.collectionsList(), []);
  const items = page.data?.items ?? [];
  const s = summary.data;
  const pageIdx = cursors.length - 1;

  // Mantener la selección coherente con los datos refrescados.
  useEffect(() => {
    if (!page.data) return;
    setSel((m) => {
      const next = new Map<number, DuplicateRow>();
      for (const [id, row] of m) {
        const fresh = page.data!.items.find((r) => r.cardId === id);
        if (fresh) next.set(id, fresh);
        else if (row) next.set(id, row);
      }
      return next;
    });
  }, [page.data]);

  const selected = useMemo(() => [...sel.values()], [sel]);
  const selCopies = selected.reduce((a, r) => a + r.qty, 0);
  const selValue = selected.reduce((a, r) => a + rowValue(r), 0);
  const ids = selected.flatMap((r) => r.copyIds);
  const allOnPage = items.length > 0 && items.every((r) => sel.has(r.cardId));

  const toggle = (r: DuplicateRow) =>
    setSel((m) => {
      const n = new Map(m);
      if (n.has(r.cardId)) n.delete(r.cardId);
      else n.set(r.cardId, r);
      return n;
    });
  const toggleAll = () =>
    setSel((m) => {
      const n = new Map(m);
      if (allOnPage) items.forEach((r) => n.delete(r.cardId));
      else items.forEach((r) => n.set(r.cardId, r));
      return n;
    });

  const bulk = async (fn: () => Promise<number>, msg: (n: number) => string, clear = false) => {
    setBusy(true);
    try {
      const n = await fn();
      toast(msg(n));
      if (clear) setSel(new Map());
      bump();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    const path = await save({ defaultPath: `repetidas-${todayIso()}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    bulk(() => api.duplicatesExportCsv(path, collectionId), (n) => `Lista exportada: ${n} cartas`);
  };

  const kpis = s
    ? [
        { label: "Ejemplares sobrantes", value: num(s.copies), note: `de ${num(s.cards)} cartas distintas` },
        { label: "Valor estimado", value: money(s.valueCents), note: "según tus valoraciones" },
        { label: "En venta", value: num(s.forSale), note: s.forSaleCents ? `${money(s.forSaleCents)} en precios pedidos` : "sin precios pedidos" },
        { label: "Para cambio", value: num(s.forTrade), note: `${num(s.reserved)} reservadas` },
        { label: "Sin asignar", value: num(s.unassigned), note: "asigna un destino en lote" },
      ]
    : [];

  return (
    <>
      <PageHeader title="Repetidas" subtitle={s ? `${num(s.copies)} ejemplares sobrantes de ${num(s.cards)} cartas` : "…"}>
        <Button onClick={exportCsv} disabled={busy || !s?.cards}>
          Exportar lista (CSV)
        </Button>
        <Button
          variant="primary"
          disabled={busy || sel.size === 0}
          title={sel.size === 0 ? "Selecciona las cartas que vendes o cambias" : undefined}
          onClick={() =>
            setSelling(selected.flatMap((r) => r.copyIds.map((copyId) => ({ copyId, cardId: r.cardId, label: `${r.name} · ${r.cardType} · Nº ${r.number}` }))))
          }
        >
          Registrar venta o cambio
        </Button>
      </PageHeader>
      <ErrorBanner error={page.error ?? summary.error} />

      <section aria-label="Resumen" className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-4">
        {kpis.map((k) => (
          <div key={k.label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{k.label}</span>
            <span className="font-display text-[28px] font-bold">{k.value}</span>
            <span className="text-[13px] text-sub">{k.note}</span>
          </div>
        ))}
      </section>

      {page.data && page.data.total === 0 && collectionId === null ? (
        <Empty title="No tienes repetidas">
          <span>Cuando una carta tenga más de un ejemplar en tu poder, los sobrantes aparecerán aquí para venderlos o cambiarlos.</span>
        </Empty>
      ) : (
        <section aria-label="Cartas repetidas" className="flex flex-col overflow-hidden rounded-xl border border-line bg-panel">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-[18px] py-3.5">
            <span className="font-semibold">
              {num(sel.size)} seleccionadas{sel.size ? ` · ${num(selCopies)} ejemplares` : ""}
            </span>
            <span className="text-sub">Valor del lote: {money(selValue)}</span>
            <span className="flex-1" />
            <label className="flex items-center gap-2 text-sub">
              Colección
              <Select
                value={collectionId ?? ""}
                onChange={(e) => setCollectionId(e.target.value ? Number(e.target.value) : null)}
                className="min-h-10 w-auto"
              >
                <option value="">Todas</option>
                {(cols.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {collectionName(c)}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          {sel.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-[#1A2340] px-[18px] py-3">
              <span className="text-sm text-sub">Aplicar a los sobrantes seleccionados:</span>
              <Select aria-label="Destino" value={dest} onChange={(e) => setDest(e.target.value as Destination)} className="min-h-10 w-auto">
                {(["venta", "cambio", "reservada", "coleccion"] as Destination[]).map((d) => (
                  <option key={d} value={d}>
                    {DEST_SHORT[d]}
                  </option>
                ))}
              </Select>
              <Button className="min-h-10" disabled={busy} onClick={() => bulk(() => api.copiesSetDestination(ids, dest), (n) => `Destino aplicado a ${n} ejemplares`)}>
                Cambiar destino
              </Button>
              <span className="mx-1 h-6 w-px bg-line2" />
              <TextInput aria-label="Precio por unidad" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Precio/u €" className="min-h-10 w-28" />
              <Button
                className="min-h-10"
                disabled={busy}
                onClick={() => {
                  const c = parseEuros(price);
                  if (c === undefined) return toast("Precio no válido (ejemplo: 1,50)", "error");
                  bulk(() => api.copiesSetPrice(ids, c), (n) => (c === null ? `Precio quitado de ${n} ejemplares` : `Precio aplicado a ${n} ejemplares`));
                }}
              >
                Poner precio
              </Button>
              <span className="flex-1" />
              <Button
                variant="danger"
                className="min-h-10"
                disabled={busy}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Dar de baja los sobrantes",
                    message: `Se darán de baja ${selCopies} ejemplares sobrantes sin registrar importes (perdidos, regalados…). Para una venta o un cambio usa «Registrar venta o cambio». El ejemplar principal de cada carta se conserva.`,
                    confirm: "Dar de baja",
                  });
                  if (ok) bulk(() => api.copiesDisposeBulk(ids, null), (n) => `${n} ejemplares dados de baja`, true);
                }}
              >
                Dar de baja
              </Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left">
              <thead>
                <tr className="text-xs text-sub">
                  <th className="w-8 px-[18px] py-3">
                    <input type="checkbox" aria-label="Seleccionar todas las de esta página" checked={allOnPage} onChange={toggleAll} className="size-[18px] accent-gold" />
                  </th>
                  <th className="px-3 py-3 font-semibold">Carta</th>
                  <th className="px-3 py-3 font-semibold">Colección</th>
                  <th className="px-3 py-3 font-semibold">Estado</th>
                  <th className="px-3 py-3 text-right font-semibold">Sobrantes</th>
                  <th className="px-3 py-3 text-right font-semibold">Precio unidad</th>
                  <th className="px-[18px] py-3 font-semibold">Destino</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 && (
                  <tr className="border-t border-line">
                    <td colSpan={7} className="px-[18px] py-6 text-sub">
                      Sin repetidas en esta colección.
                    </td>
                  </tr>
                )}
                {items.map((r) => {
                  const on = sel.has(r.cardId);
                  const src = url(r.cover);
                  return (
                    <tr key={r.cardId} className="border-t border-line" style={{ background: on ? "#1A2340" : undefined }}>
                      <td className="px-[18px] py-2.5">
                        <input type="checkbox" aria-label={`Seleccionar ${r.name}`} checked={on} onChange={() => toggle(r)} className="size-[18px] accent-gold" />
                      </td>
                      <td className="px-3 py-2.5">
                        <Link to={`/carta/${r.cardId}`} className="flex items-center gap-3 text-ink no-underline">
                          {src ? (
                            <img src={src} alt="" loading="lazy" className="h-[42px] w-[30px] flex-none rounded object-cover" />
                          ) : (
                            <span aria-hidden className="h-[42px] w-[30px] flex-none rounded border border-white/15" style={{ background: tone(r.cardId) }} />
                          )}
                          <span className="flex flex-col">
                            <span className="font-semibold">{r.name}</span>
                            <span className="text-xs text-sub">
                              Nº {r.number} · {r.cardType}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 text-sub">
                        {collectionName({ name: r.collection, season: r.season })}
                      </td>
                      <td className="px-3 py-2.5">{r.conditions.join(", ")}</td>
                      <td className="px-3 py-2.5 text-right font-display font-bold text-gold">×{r.qty}</td>
                      <td className="px-3 py-2.5 text-right">{r.askingMixed ? "Varios" : money(r.askingCents)}</td>
                      <td className="px-[18px] py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {r.destinations.map((d) => (
                            <span key={d} className="rounded-md bg-chip px-[9px] py-[3px] text-xs font-semibold" style={{ color: DEST_COLOR[d] }}>
                              {DEST_SHORT[d]}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line px-[18px] py-3 text-sub">
            <span>
              {items.length > 0 ? `${num(pageIdx * PAGE + 1)}–${num(pageIdx * PAGE + items.length)} de ${num(page.data?.total ?? 0)}` : ""}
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
      )}
      {selling && (
        <TransactionFormModal
          kind="venta"
          presetOut={selling}
          onClose={() => {
            setSelling(null);
            setSel(new Map());
          }}
        />
      )}
    </>
  );
}
