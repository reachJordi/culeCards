import { collectionName } from "../lib/report";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api, errorText } from "../api";
import { useAsync, useDataVersion, useDebounced } from "../lib/hooks";
import { centsToInput, date, money, parseEuros, todayIso, TX_LABEL } from "../lib/format";
import { CardFormModal } from "./forms";
import { Button, ErrorBanner, Field, Modal, SearchBox, Select, TextArea, TextInput, useToast } from "./ui";
import type { CardFilters, Condition, TxKind } from "../types";

const CONDITIONS: Condition[] = ["Perfecta", "Buena", "Con defectos"];
const KINDS: TxKind[] = ["compra", "venta", "cambio"];

/** Ejemplar que sale (venta o cambio). */
export interface OutLine {
  copyId: number;
  cardId: number;
  label: string;
}
/** Carta que entra como ejemplar nuevo (compra o cambio). */
interface InLine {
  key: number;
  cardId: number;
  label: string;
  condition: Condition;
  cost: string;
}

let lineKey = 0;

/** Buscador compacto de cartas del catálogo. */
function CardPicker({
  status,
  placeholder,
  onPick,
  onCreate,
}: {
  status?: CardFilters["status"];
  placeholder: string;
  onPick: (id: number, label: string) => void;
  onCreate?: () => void;
}) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 200);
  const res = useAsync(
    () => (dq.trim() ? api.cardsList({ status, query: dq.trim() }, "jugador", null, 8) : Promise.resolve(null)),
    [dq, status],
  );
  const items = res.data?.items ?? [];
  return (
    <div className="flex flex-col gap-2">
      <SearchBox value={q} onChange={setQ} placeholder={placeholder} className="max-w-none" />
      {dq.trim() && (
        <div className="flex max-h-[220px] flex-col overflow-y-auto rounded-xl border border-line">
          {items.length === 0 && <span className="px-4 py-3 text-sub">{res.loading ? "Buscando…" : "Sin resultados."}</span>}
          {items.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                onPick(c.id, `${c.name} · ${c.cardType} · Nº ${c.number}`);
                setQ("");
              }}
              className="flex cursor-pointer items-center gap-3 border-0 border-b border-line bg-transparent px-4 py-2 text-left text-ink last:border-b-0 hover:bg-chip"
            >
              <span className="w-14 font-display font-semibold text-sub">Nº {c.number}</span>
              <span className="flex-1 font-semibold">{c.name}</span>
              <span className="text-sm text-sub">
                {c.cardType} · {collectionName({ name: c.collection, season: c.season })}
                {status === "tengo" ? ` · ${c.copies} en tu poder` : ""}
              </span>
            </button>
          ))}
        </div>
      )}
      {onCreate && (
        <span className="text-[13px] text-sub">
          ¿No está en el catálogo?{" "}
          <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-gold" onClick={onCreate}>
            Crear la carta
          </button>
        </span>
      )}
    </div>
  );
}

function LineList({ title, children, empty }: { title: string; children: React.ReactNode; empty: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[13px] font-semibold text-soft">{title}</span>
      {empty ? (
        <span className="rounded-lg border border-dashed border-line2 px-3 py-2.5 text-[13px] text-sub">Ninguno todavía.</span>
      ) : (
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">{children}</div>
      )}
    </div>
  );
}

const removeBtn = "cursor-pointer border-0 bg-transparent px-2 text-lg leading-none text-sub hover:text-neg";

export function TransactionFormModal({
  kind: initialKind = "compra",
  presetOut = [],
  txId,
  onClose,
}: {
  kind?: TxKind;
  presetOut?: OutLine[];
  txId?: number;
  onClose: () => void;
}) {
  const editing = txId != null;
  const detail = useAsync(() => (txId != null ? api.transactionGet(txId) : Promise.resolve(null)), [txId]);
  const parties = useAsync(() => api.transactionCounterparties(), []);
  const { bump } = useDataVersion();
  const toast = useToast();
  const [kind, setKind] = useState<TxKind>(initialKind);
  const [occurredAt, setOccurredAt] = useState(todayIso());
  const [counterparty, setCounterparty] = useState("");
  const [concept, setConcept] = useState("");
  const [amount, setAmount] = useState("");
  const [cashDir, setCashDir] = useState<"none" | "paid" | "received">("none");
  const [notes, setNotes] = useState("");
  const [outLines, setOutLines] = useState<OutLine[]>(presetOut);
  const [initialOut] = useState(outLines);
  const [inLines, setInLines] = useState<InLine[]>([]);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [undo, setUndo] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cargar la transacción al editar.
  const d = detail.data;
  useEffect(() => {
    if (!d) return;
    setKind(d.kind);
    setOccurredAt(d.occurredAt);
    setCounterparty(d.counterparty ?? "");
    setConcept(d.concept ?? "");
    setAmount(centsToInput(Math.abs(d.amountCents)));
    setCashDir(d.amountCents < 0 ? "paid" : d.amountCents > 0 ? "received" : "none");
    setNotes(d.notes ?? "");
  }, [d]);

  const takesIn = kind !== "venta";
  const takesOut = kind !== "compra";

  const addOut = async (cardId: number, label: string) => {
    try {
      const card = await api.cardGet(cardId);
      const taken = new Set(outLines.map((l) => l.copyId));
      // El último ejemplar activo en el orden de la ficha es el sobrante de peor estado.
      const free = card.copies.filter((c) => !c.disposedAt && !taken.has(c.id));
      const pick = free[free.length - 1];
      if (!pick) return toast("No te quedan más ejemplares de esa carta", "error");
      setOutLines((ls) => [...ls, { copyId: pick.id, cardId, label: `${label} · ${pick.condition}` }]);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const addIn = (cardId: number, label: string) =>
    setInLines((ls) => [...ls, { key: ++lineKey, cardId, label, condition: "Perfecta", cost: "" }]);

  const signedAmount = (): number | undefined => {
    const c = parseEuros(amount);
    if (c === undefined) return undefined;
    const v = c ?? 0;
    if (kind === "compra") return -v;
    if (kind === "venta") return v;
    return cashDir === "paid" ? -v : cashDir === "received" ? v : 0;
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null);
    const amt = signedAmount();
    if (amt === undefined) return setError("Importe no válido (ejemplo: 42,50)");
    const costs = inLines.map((l) => parseEuros(l.cost));
    if (costs.some((c) => c === undefined)) return setError("Algún coste por ejemplar no es válido");
    setBusy(true);
    try {
      await api.transactionSave({
        id: txId,
        kind,
        occurredAt,
        counterparty: counterparty.trim() || null,
        concept: concept.trim() || null,
        amountCents: amt,
        notes: notes.trim() || null,
        outCopyIds: editing || !takesOut ? [] : outLines.map((l) => l.copyId),
        incoming:
          editing || !takesIn
            ? []
            : inLines.map((l, i) => ({ cardId: l.cardId, condition: l.condition, costCents: kind === "compra" ? (costs[i] as number | null) : null })),
      });
      bump();
      toast(editing ? "Transacción actualizada" : `${TX_LABEL[kind]} registrada`);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.transactionDelete(txId!, undo);
      bump();
      toast("Transacción eliminada");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  if (creating) {
    return (
      <CardFormModal
        defaultOwned={false}
        onClose={() => setCreating(false)}
        onSaved={async (id) => {
          const c = await api.cardGet(id);
          addIn(id, `${c.player ?? c.title ?? "Carta"} · ${c.cardType} · Nº ${c.number}`);
          setCreating(false);
        }}
      />
    );
  }

  // Vista previa del reparto del importe.
  const amt = signedAmount();
  const explicitCosts = inLines.reduce((a, l) => a + (parseEuros(l.cost) ?? 0), 0);
  const autoIn = inLines.filter((l) => !l.cost.trim()).length;
  let splitHint = "";
  if (!editing && amt !== undefined) {
    if (amt < 0 && takesIn && autoIn > 0) {
      const each = Math.max(0, -amt - (kind === "compra" ? explicitCosts : 0)) / autoIn;
      splitHint = `Coste por ejemplar que entra: ${money(Math.round(each))}${autoIn > 1 ? " (a partes iguales)" : ""}.`;
    } else if (amt > 0 && takesOut && outLines.length > 0) {
      splitHint = `Precio por ejemplar que sale: ${money(Math.round(amt / outLines.length))}${outLines.length > 1 ? " (a partes iguales)" : ""}.`;
    }
  }

  // Lo añadido con botones, y lo escrito antes de crear una carta desde aquí, también son cambios sin guardar.
  const hasDraft = !editing && !!(amount || counterparty || concept || notes || inLines.length || outLines !== initialOut);

  const amountLabel = kind === "compra" ? "Importe pagado (€)" : kind === "venta" ? "Importe cobrado (€)" : "Importe (€)";

  return (
    <Modal
      title={editing ? `Editar ${TX_LABEL[kind].toLowerCase()}` : "Nueva transacción"}
      onClose={onClose}
      dirty={hasDraft || undefined}
      width={720}
      footer={
        deleting ? (
          <>
            <Button onClick={() => setDeleting(false)}>Cancelar</Button>
            <Button variant="danger" disabled={busy} onClick={remove}>
              Eliminar transacción
            </Button>
          </>
        ) : (
          <>
            {editing && (
              <Button variant="danger" className="mr-auto" disabled={busy || !d} onClick={() => setDeleting(true)}>
                Eliminar
              </Button>
            )}
            <Button onClick={onClose}>Cancelar</Button>
            <Button variant="primary" disabled={busy || (editing && !d)} onClick={() => submit()}>
              {editing ? "Guardar" : `Registrar ${TX_LABEL[kind].toLowerCase()}`}
            </Button>
          </>
        )
      }
    >
      {deleting ? (
        <div className="flex flex-col gap-3">
          <p className="m-0">
            Se eliminará <strong>{d?.concept ?? "la transacción"}</strong> del registro económico.
          </p>
          {d && d.copiesIn + d.copiesOut > 0 ? (
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-bg/40 p-3">
              <input type="checkbox" checked={undo} onChange={(e) => setUndo(e.target.checked)} className="mt-1 size-4 accent-gold" />
              <span>
                Deshacer también los movimientos de ejemplares
                <span className="block text-[13px] text-sub">
                  {d.copiesIn > 0 && `Se borrarán los ${d.copiesIn} ejemplares que entraron (y sus fotos). `}
                  {d.copiesOut > 0 && `Los ${d.copiesOut} ejemplares que salieron volverán a tu colección.`}
                  {" "}Si lo desmarcas, los ejemplares se quedan como están.
                </span>
              </span>
            </label>
          ) : (
            <span className="text-sub">No tiene ejemplares asociados.</span>
          )}
          <span className="text-[13px] text-sub">Esta acción no se puede deshacer.</span>
        </div>
      ) : (
        <form onSubmit={submit} className="grid grid-cols-2 gap-4">
          {!editing && (
            <div className="col-span-2">
              <div role="group" aria-label="Tipo de transacción" className="flex gap-1.5">
                {KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={kind === k}
                    onClick={() => setKind(k)}
                    className={`min-h-10 flex-1 cursor-pointer rounded-lg border font-semibold ${kind === k ? "border-garnet bg-garnet text-white" : "border-line2 bg-bg text-soft"}`}
                  >
                    {TX_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <Field label="Fecha">
            <TextInput type="date" value={occurredAt} max={todayIso()} onChange={(e) => setOccurredAt(e.target.value)} required />
          </Field>
          <Field label="Contraparte" hint="Wallapop, Todocolección, en persona…">
            <TextInput list="tx-parties" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} />
            <datalist id="tx-parties">
              {(parties.data ?? []).map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
          {kind === "cambio" ? (
            <div className="col-span-2 grid grid-cols-2 gap-4">
              <Field label="Dinero en el cambio">
                <Select value={cashDir} onChange={(e) => setCashDir(e.target.value as typeof cashDir)}>
                  <option value="none">Sin dinero</option>
                  <option value="paid">Pagué la diferencia</option>
                  <option value="received">Recibí la diferencia</option>
                </Select>
              </Field>
              {cashDir !== "none" && (
                <Field label={amountLabel}>
                  <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="5,00" />
                </Field>
              )}
            </div>
          ) : (
            <Field label={amountLabel}>
              <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="42,00" />
            </Field>
          )}
          <div className={kind === "cambio" ? "col-span-2" : ""}>
            <Field label="Concepto">
              <TextInput value={concept} onChange={(e) => setConcept(e.target.value)} placeholder={editing ? "" : "Automático a partir de las cartas"} />
            </Field>
          </div>

          {editing && d && d.items.length > 0 && (
            <div className="col-span-2 flex flex-col gap-2">
              <span className="text-[13px] font-semibold text-soft">Ejemplares (no se pueden cambiar en una transacción ya registrada)</span>
              <div className="flex flex-col overflow-hidden rounded-xl border border-line">
                {d.items.map((it) => (
                  <div key={it.id} className="flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0">
                    <span className="w-14 text-xs font-semibold" style={{ color: it.direction === "in" ? "#4CCB8F" : "#FF9C8A" }}>
                      {it.direction === "in" ? "Entra" : "Sale"}
                    </span>
                    <span className="flex-1">
                      {it.name ? `${it.name} · ${it.cardType} · Nº ${it.number}` : <span className="text-sub">Ejemplar eliminado</span>}
                    </span>
                    <span className="text-sub">{it.amountCents != null ? money(it.amountCents) : "—"}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!editing && takesIn && (
            <div className="col-span-2 flex flex-col gap-2 rounded-xl border border-line bg-bg/40 p-4">
              <LineList title={kind === "cambio" ? "Cartas que recibes" : "Cartas que compras"} empty={inLines.length === 0}>
                {inLines.map((l) => (
                  <div key={l.key} className="flex items-center gap-2 border-b border-line px-3 py-1.5 last:border-b-0">
                    <span className="min-w-0 flex-1 truncate">{l.label}</span>
                    <Select
                      aria-label="Estado"
                      value={l.condition}
                      onChange={(e) => setInLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, condition: e.target.value as Condition } : x)))}
                      className="min-h-9 w-36"
                    >
                      {CONDITIONS.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </Select>
                    {kind === "compra" && (
                      <TextInput
                        aria-label="Coste del ejemplar"
                        inputMode="decimal"
                        value={l.cost}
                        onChange={(e) => setInLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, cost: e.target.value } : x)))}
                        placeholder="Coste €"
                        className="min-h-9 w-24"
                      />
                    )}
                    <button type="button" aria-label="Quitar" className={removeBtn} onClick={() => setInLines((ls) => ls.filter((x) => x.key !== l.key))}>
                      ×
                    </button>
                  </div>
                ))}
              </LineList>
              <CardPicker placeholder="Buscar la carta que entra…" onPick={addIn} onCreate={() => setCreating(true)} />
              {kind === "compra" && (
                <span className="text-[13px] text-sub">
                  Puedes registrar compras sin cartas (sobres, cajas): se cuentan como inversión. El coste por ejemplar es opcional; si lo dejas vacío
                  se reparte lo pagado.
                </span>
              )}
            </div>
          )}

          {!editing && takesOut && (
            <div className="col-span-2 flex flex-col gap-2 rounded-xl border border-line bg-bg/40 p-4">
              <LineList title={kind === "cambio" ? "Ejemplares que entregas" : "Ejemplares que vendes"} empty={outLines.length === 0}>
                {outLines.map((l) => (
                  <div key={l.copyId} className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-b-0">
                    <span className="min-w-0 flex-1 truncate">{l.label}</span>
                    <button type="button" aria-label="Quitar" className={removeBtn} onClick={() => setOutLines((ls) => ls.filter((x) => x.copyId !== l.copyId))}>
                      ×
                    </button>
                  </div>
                ))}
              </LineList>
              <CardPicker status="tengo" placeholder="Buscar entre las cartas que tienes…" onPick={addOut} />
              <span className="text-[13px] text-sub">Al registrarla, estos ejemplares se dan de baja de tu colección.</span>
            </div>
          )}

          {splitHint && <span className="col-span-2 text-[13px] text-gold">{splitHint}</span>}

          <div className="col-span-2">
            <Field label="Notas">
              <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
            </Field>
          </div>
          {editing && d && (
            <span className="col-span-2 text-[13px] text-sub">
              Registrada el {date(d.occurredAt)} · si cambias el importe, se vuelve a repartir a partes iguales entre sus ejemplares.
            </span>
          )}
          <button type="submit" hidden />
        </form>
      )}
      <ErrorBanner error={error ?? detail.error} />
    </Modal>
  );
}


