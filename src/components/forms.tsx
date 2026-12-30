import { collectionName } from "../lib/report";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion, useDebounced } from "../lib/hooks";
import { CustomInput, useCustomDraft } from "./CustomFields";
import { CoverField } from "./CollectionCover";
import { SeriesManagerModal } from "./SeriesManager";
import { centsToInput, parseEuros, todayIso } from "../lib/format";
import { Button, ErrorBanner, Field, Modal, Select, TextArea, TextInput, useConfirm, useToast } from "./ui";
import type { CardDetail, Collection, Condition, CopyRow, CustomValue, Destination, Player, Priority, Publisher, WantEntry } from "../types";

const CONDITIONS: Condition[] = ["Perfecta", "Buena", "Con defectos"];
const DESTINATIONS: { v: Destination; l: string }[] = [
  { v: "coleccion", l: "En colección" },
  { v: "venta", l: "En venta" },
  { v: "cambio", l: "Para cambio" },
  { v: "reservada", l: "Reservada" },
];

const nullable = (s: string) => (s.trim() === "" ? null : s.trim());
const intOrNull = (s: string) => (s.trim() === "" ? null : Number.parseInt(s, 10));

function useSubmit(onDone: () => void) {
  const { bump } = useDataVersion();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, okMsg?: string, close = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      bump();
      if (okMsg) toast(okMsg);
      if (close) onDone();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

// ======================= Carta =======================

export function CardFormModal({
  card,
  defaultCollectionId,
  defaultOwned = true,
  onClose,
  onSaved,
}: {
  card?: CardDetail;
  defaultCollectionId?: number;
  defaultOwned?: boolean;
  onClose: () => void;
  onSaved?: (id: number) => void;
}) {
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [collectionId, setCollectionId] = useState<string>(String(card?.collectionId ?? defaultCollectionId ?? ""));
  const [player, setPlayer] = useState(card?.player ?? "");
  const [title, setTitle] = useState(card?.title ?? "");
  const [number, setNumber] = useState(card?.number ?? "");
  const [cardType, setCardType] = useState(card?.cardType ?? "Base");
  const [notes, setNotes] = useState(card?.notes ?? "");
  const [owned, setOwned] = useState(defaultOwned);
  const [condition, setCondition] = useState<Condition>("Perfecta");
  const [location, setLocation] = useState("");
  const [acquiredAt, setAcquiredAt] = useState(todayIso());
  const [cost, setCost] = useState("");
  const [suggest, setSuggest] = useState<Player[]>([]);
  const q = useDebounced(player, 200);
  const { busy, error, run, setError } = useSubmit(onClose);
  const isNew = !card;
  const [savedCount, setSavedCount] = useState(0);

  useEffect(() => {
    api.collectionsList().then((cs) => {
      setCollections(cs);
      if (!collectionId && cs.length > 0) setCollectionId(String(cs[0].id));
    });
    api.cardTypes().then(setTypes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (q.trim().length < 1) return setSuggest([]);
    api.playersList(q, null, 20).then((p) => setSuggest(p.items));
  }, [q]);

  const save = async (again: boolean) => {
    const costCents = parseEuros(cost);
    if (isNew && owned && costCents === undefined) return setError("Coste no válido (ejemplo: 12,50)");
    let savedId = 0;
    const ok = await run(
      async () => {
        savedId = await api.cardSave({
          id: card?.id,
          collectionId: Number(collectionId),
          playerName: nullable(player),
          number,
          title: nullable(title),
          cardType: nullable(cardType),
          notes: nullable(notes),
          firstCopy: isNew && owned ? { condition, location: nullable(location), acquiredAt: nullable(acquiredAt), costCents: costCents ?? null } : null,
        });
      },
      isNew ? `Carta Nº ${number.trim()} guardada` : "Cambios guardados",
      !again,
    );
    if (!ok) return;
    if (again) {
      setSavedCount((n) => n + 1);
      setNumber("");
      setCost("");
      setPlayer("");
      setTitle("");
      setNotes("");
      document.getElementById("card-number")?.focus();
    } else {
      onSaved?.(savedId);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save(false);
  };

  if (collections && collections.length === 0) {
    return (
      <Modal title="Añadir carta" onClose={onClose} width={480}>
        <p className="m-0 text-soft">
          Antes de añadir cartas necesitas al menos una colección (por ejemplo, «Adrenalyn XL LaLiga 2025-26»).
        </p>
        <div className="flex justify-end">
          <Link to="/colecciones?nueva=1" onClick={onClose}>
            <Button variant="primary">Crear una colección</Button>
          </Link>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={isNew ? "Añadir carta" : "Editar carta"}
      onClose={onClose}
      savedCount={savedCount}
      width={640}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          {isNew && (
            <Button disabled={busy} onClick={() => save(true)}>
              Guardar y añadir otra
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => save(false)}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label="Colección">
            <Select value={collectionId} onChange={(e) => setCollectionId(e.target.value)} required>
              {(collections ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {collectionName(c)} · {c.publisher}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Número">
          <TextInput id="card-number" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="64, 45-A…" required />
        </Field>
        <Field label="Tipo">
          <TextInput list="card-types" value={cardType} onChange={(e) => setCardType(e.target.value)} placeholder="Base" />
          <datalist id="card-types">
            {types.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </Field>
        <Field label="Jugador" hint="Si no existe, se crea automáticamente.">
          <TextInput list="players-suggest" value={player} onChange={(e) => setPlayer(e.target.value)} placeholder="Lamine Yamal" />
          <datalist id="players-suggest">
            {suggest.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        </Field>
        <Field label="Título (opcional)" hint="Para cartas sin jugador: escudo, plantilla…">
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="col-span-2">
          <Field label="Notas">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </Field>
        </div>
        {isNew && (
          <div className="col-span-2 flex flex-col gap-4 rounded-xl border border-line bg-bg/40 p-4">
            <label className="flex cursor-pointer items-center gap-3 font-medium">
              <input type="checkbox" checked={owned} onChange={(e) => setOwned(e.target.checked)} className="size-4 accent-gold" />
              La tengo: añadir un ejemplar
            </label>
            {owned && (
              <div className="grid grid-cols-4 gap-4">
                <Field label="Estado">
                  <Select value={condition} onChange={(e) => setCondition(e.target.value as Condition)}>
                    {CONDITIONS.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Ubicación">
                  <TextInput value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Archivador 3" />
                </Field>
                <Field label="Adquisición">
                  <TextInput type="date" value={acquiredAt} onChange={(e) => setAcquiredAt(e.target.value)} />
                </Field>
                <Field label="Coste (€)" hint="Opcional: registra la compra">
                  <TextInput inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0,80" />
                </Field>
              </div>
            )}
          </div>
        )}
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

// ======================= Wantlist =======================

const PRIORITIES: { v: Priority; l: string }[] = [
  { v: 1, l: "Alta" },
  { v: 2, l: "Media" },
  { v: 3, l: "Baja" },
];

export function WantFormModal({
  cardId,
  cardName,
  entry,
  onClose,
}: {
  cardId: number;
  cardName: string;
  entry?: WantEntry | null;
  onClose: () => void;
}) {
  const [priority, setPriority] = useState<Priority>(entry?.priority ?? 2);
  const [max, setMax] = useState(centsToInput(entry?.maxPriceCents));
  const [seen, setSeen] = useState(centsToInput(entry?.lastSeenCents));
  const [notes, setNotes] = useState(entry?.notes ?? "");
  const { busy, error, run, setError } = useSubmit(onClose);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const m = parseEuros(max);
    const s = parseEuros(seen);
    if (m === undefined || s === undefined) return setError("Importe no válido (ejemplo: 12,50)");
    run(
      () => api.wantlistSave({ cardId, priority, maxPriceCents: m, lastSeenCents: s, notes: nullable(notes) }),
      entry ? "Wantlist actualizada" : "Añadida a la wantlist",
    );
  };
  return (
    <Modal
      title={entry ? "Editar en la wantlist" : "Añadir a la wantlist"}
      onClose={onClose}
      dirty={priority !== (entry?.priority ?? 2) || undefined}
      width={480}
      footer={
        <>
          {entry && (
            <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => run(() => api.wantlistRemove(cardId), "Retirada de la wantlist")}>
              Quitar de la wantlist
            </Button>
          )}
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <span className="-mt-2 text-sub">{cardName}</span>
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label="Prioridad">
            <div role="group" className="flex gap-1.5">
              {PRIORITIES.map((p) => (
                <button
                  key={p.v}
                  type="button"
                  aria-pressed={priority === p.v}
                  onClick={() => setPriority(p.v)}
                  className={`min-h-10 flex-1 cursor-pointer rounded-lg border font-semibold ${priority === p.v ? "border-garnet bg-garnet text-white" : "border-line2 bg-bg text-soft"}`}
                >
                  {p.l}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <Field label="Pago máximo (€)">
          <TextInput inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="60,00" />
        </Field>
        <Field label="Último precio visto (€)">
          <TextInput inputMode="decimal" value={seen} onChange={(e) => setSeen(e.target.value)} placeholder="68,00" />
        </Field>
        <div className="col-span-2">
          <Field label="Notas">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Solo en estado perfecto…" />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

// ======================= Ejemplar =======================

export function CopyFormModal({
  cardId,
  copy,
  customValues = [],
  onClose,
}: {
  cardId: number;
  copy?: CopyRow;
  customValues?: CustomValue[];
  onClose: () => void;
}) {
  const allFields = useAsync(() => api.customFieldsList(), []);
  const copyFields = (allFields.data ?? []).filter((f) => f.scope === "copy");
  const custom = useCustomDraft(copyFields, customValues, copy?.id);
  const [condition, setCondition] = useState<Condition>(copy?.condition ?? "Perfecta");
  const [location, setLocation] = useState(copy?.location ?? "");
  const [destination, setDestination] = useState<Destination>(copy?.destination ?? "coleccion");
  const [price, setPrice] = useState(centsToInput(copy?.askingPriceCents));
  const [acquiredAt, setAcquiredAt] = useState(copy?.acquiredAt ?? todayIso());
  const [notes, setNotes] = useState(copy?.notes ?? "");
  const [cost, setCost] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const { busy, error, run, setError } = useSubmit(onClose);
  const confirm = useConfirm();
  const dispose = async () => {
    if (
      await confirm({
        title: "Dar de baja el ejemplar",
        message: "Deja de contar en tu colección sin registrar importes (perdido, regalado…). Para una venta o un cambio usa «Vender» en la ficha. Se conserva en el historial.",
        confirm: "Dar de baja",
      })
    )
      run(() => api.copyDispose(copy!.id), "Ejemplar dado de baja");
  };
  const remove = async () => {
    if (
      await confirm({
        title: "Eliminar ejemplar",
        message: "Úsalo solo si lo añadiste por error: el ejemplar se borra definitivamente.",
        confirm: "Eliminar",
        danger: true,
      })
    )
      run(() => api.copyDelete(copy!.id), "Ejemplar eliminado");
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const cents = parseEuros(price);
    if (cents === undefined) return setError("Precio no válido (ejemplo: 12,50)");
    const costCents = parseEuros(cost);
    if (costCents === undefined) return setError("Coste no válido (ejemplo: 12,50)");
    run(
      async () => {
        const id = await api.copySave({
          id: copy?.id,
          cardId,
          condition,
          location: nullable(location),
          destination,
          askingPriceCents: cents,
          acquiredAt: nullable(acquiredAt),
          notes: nullable(notes),
          costCents: copy ? null : costCents,
          counterparty: copy ? null : nullable(counterparty),
        });
        if (copyFields.length > 0) await api.customValuesSet("copy", id, custom.payload());
      },
      copy ? "Ejemplar actualizado" : costCents != null ? "Ejemplar y compra registrados" : "Ejemplar añadido",
    );
  };

  return (
    <Modal
      title={copy ? "Editar ejemplar" : "Añadir ejemplar"}
      onClose={onClose}
      footer={
        <>
          {copy && (
            <>
              <Button variant="danger" disabled={busy} onClick={remove}>
                Eliminar
              </Button>
              <Button className="mr-auto" disabled={busy} onClick={dispose}>
                Dar de baja
              </Button>
            </>
          )}
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        <Field label="Estado">
          <Select value={condition} onChange={(e) => setCondition(e.target.value as Condition)}>
            {CONDITIONS.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <Field label="Destino">
          <Select value={destination} onChange={(e) => setDestination(e.target.value as Destination)}>
            {DESTINATIONS.map((d) => (
              <option key={d.v} value={d.v}>
                {d.l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Ubicación">
          <TextInput value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Archivador 3 · hoja 12" />
        </Field>
        <Field label="Adquisición">
          <TextInput type="date" value={acquiredAt} onChange={(e) => setAcquiredAt(e.target.value)} />
        </Field>
        {destination === "venta" && (
          <Field label="Precio pedido (€)">
            <TextInput inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="12,50" />
          </Field>
        )}
        {!copy && (
          <div className="col-span-2 grid grid-cols-2 gap-4 rounded-xl border border-line bg-bg/40 p-4">
            <Field label="Coste (€)" hint="Opcional: se registra como compra en Economía">
              <TextInput inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="42,00" />
            </Field>
            <Field label="Comprada en">
              <TextInput value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="Todocolección, quiosco…" />
            </Field>
          </div>
        )}
        {copyFields.map((f) => (
          <Field key={f.id} label={f.name}>
            <CustomInput field={f} value={custom.draft[f.id] ?? ""} onChange={(v) => custom.set(f.id, v)} />
          </Field>
        ))}
        <div className="col-span-2">
          <Field label="Notas">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

// ======================= Colección =======================

export function CollectionFormModal({ collection, onClose }: { collection?: Collection; onClose: () => void }) {
  const [publishers, setPublishers] = useState<Publisher[] | null>(null);
  const [publisherId, setPublisherId] = useState<string>(collection ? String(collection.publisherId) : "");
  const [newPublisher, setNewPublisher] = useState("");
  const [name, setName] = useState(collection?.name ?? "");
  const [season, setSeason] = useState(collection?.season ?? "");
  const [total, setTotal] = useState(collection?.totalCards != null ? String(collection.totalCards) : "");
  const [notes, setNotes] = useState(collection?.notes ?? "");
  const [seriesId, setSeriesId] = useState<string>(collection?.seriesId != null ? String(collection.seriesId) : "");
  const [newSeries, setNewSeries] = useState("");
  const [managing, setManaging] = useState(false);
  const seriesQ = useAsync(() => api.seriesList(), []);
  const { busy, error, run } = useSubmit(onClose);

  // Si la serie elegida se borra desde el gestor, volver a «sin serie».
  useEffect(() => {
    if (seriesQ.data && seriesId && seriesId !== "new" && !seriesQ.data.some((s) => String(s.id) === seriesId)) setSeriesId("");
  }, [seriesQ.data, seriesId]);

  useEffect(() => {
    api.publishersList().then((ps) => {
      setPublishers(ps);
      if (!publisherId) setPublisherId(ps.length ? String(ps[0].id) : "new");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    run(
      async () => {
        let pid = Number(publisherId);
        if (publisherId === "new") {
          if (!newPublisher.trim()) throw "Escribe el nombre de la editorial";
          pid = await api.publisherSave({ name: newPublisher });
        }
        let sid: number | null = seriesId ? Number(seriesId) : null;
        if (seriesId === "new") {
          if (!newSeries.trim()) throw "Escribe el nombre de la serie";
          sid = await api.seriesSave({ name: newSeries });
        }
        await api.collectionSave({
          seriesId: sid,
          id: collection?.id,
          publisherId: pid,
          name,
          season: nullable(season),
          totalCards: intOrNull(total),
          notes: nullable(notes),
        });
      },
      collection ? "Colección actualizada" : "Colección creada",
    );
  };

  return (
    <Modal
      title={collection ? "Editar colección" : "Nueva colección"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy || !publishers} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      {managing && <SeriesManagerModal onClose={() => setManaging(false)} />}
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        {collection && (
          <div className="col-span-2">
            <CoverField c={collection} />
          </div>
        )}
        <div className="col-span-2">
          <Field label="Nombre">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Adrenalyn XL LaLiga" required />
          </Field>
        </div>
        <Field label="Editorial">
          <Select value={publisherId} onChange={(e) => setPublisherId(e.target.value)}>
            {(publishers ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="new">＋ Nueva editorial…</option>
          </Select>
        </Field>
        {publisherId === "new" ? (
          <Field label="Nombre de la editorial">
            <TextInput value={newPublisher} onChange={(e) => setNewPublisher(e.target.value)} placeholder="Panini" />
          </Field>
        ) : (
          <div />
        )}
        <Field label="Serie">
          <Select value={seriesId} onChange={(e) => setSeriesId(e.target.value)}>
            <option value="">— Sin serie —</option>
            {(seriesQ.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="new">＋ Nueva serie…</option>
          </Select>
        </Field>
        {seriesId === "new" ? (
          <Field label="Nombre de la serie">
            <TextInput value={newSeries} onChange={(e) => setNewSeries(e.target.value)} placeholder="Adrenalyn XL" />
          </Field>
        ) : (
          <div className="flex items-end">
            <Button className="min-h-11" onClick={() => setManaging(true)}>
              Gestionar series…
            </Button>
          </div>
        )}
        <Field label="Temporada">
          <TextInput value={season} onChange={(e) => setSeason(e.target.value)} placeholder="2025-26" />
        </Field>
        <Field label="Total de cartas" hint="Tamaño oficial; vacío si se desconoce.">
          <TextInput type="number" min={0} value={total} onChange={(e) => setTotal(e.target.value)} />
        </Field>
        <div className="col-span-2">
          <Field label="Notas">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

// ======================= Jugador =======================

export function PlayerFormModal({ player, onClose }: { player?: Player; onClose: () => void }) {
  const [name, setName] = useState(player?.name ?? "");
  const [position, setPosition] = useState(player?.position ?? "");
  const [first, setFirst] = useState(player?.firstYear != null ? String(player.firstYear) : "");
  const [last, setLast] = useState(player?.lastYear != null ? String(player.lastYear) : "");
  const [notes, setNotes] = useState(player?.notes ?? "");
  const { busy, error, run } = useSubmit(onClose);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    run(
      () =>
        api.playerSave({
          id: player?.id,
          name,
          position: nullable(position),
          firstYear: intOrNull(first),
          lastYear: intOrNull(last),
          notes: nullable(notes),
        }),
      player ? "Jugador actualizado" : "Jugador creado",
    );
  };
  return (
    <Modal
      title={player ? "Editar jugador" : "Nuevo jugador"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label="Nombre">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
        </div>
        <div className="col-span-2">
          <Field label="Posición">
            <TextInput list="positions" value={position} onChange={(e) => setPosition(e.target.value)} />
            <datalist id="positions">
              {["Portero", "Defensa", "Centrocampista", "Extremo", "Delantero", "Entrenador"].map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
        </div>
        <Field label="Primer año en el club">
          <TextInput type="number" value={first} onChange={(e) => setFirst(e.target.value)} placeholder="2023" />
        </Field>
        <Field label="Último año" hint="Vacío si sigue en el club.">
          <TextInput type="number" value={last} onChange={(e) => setLast(e.target.value)} />
        </Field>
        <div className="col-span-2">
          <Field label="Notas">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

// ======================= Editorial =======================

export function PublisherFormModal({ publisher, onClose }: { publisher?: Publisher; onClose: () => void }) {
  const [name, setName] = useState(publisher?.name ?? "");
  const [country, setCountry] = useState(publisher?.country ?? "");
  const [notes, setNotes] = useState(publisher?.notes ?? "");
  const { busy, error, run } = useSubmit(onClose);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    run(
      () => api.publisherSave({ id: publisher?.id, name, country: nullable(country), notes: nullable(notes) }),
      publisher ? "Editorial actualizada" : "Editorial creada",
    );
  };
  return (
    <Modal
      title={publisher ? "Editar editorial" : "Nueva editorial"}
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Nombre">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Panini" required />
        </Field>
        <Field label="País">
          <TextInput value={country} onChange={(e) => setCountry(e.target.value)} placeholder="Italia" />
        </Field>
        <Field label="Notas">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </Field>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}
