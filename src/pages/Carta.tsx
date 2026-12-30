import { collectionName } from "../lib/report";
import { useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { date, DESTINATION_LABEL, money, parseEuros, todayIso, TX_LABEL } from "../lib/format";
import { CardFormModal, CopyFormModal, WantFormModal } from "../components/forms";
import { TransactionFormModal } from "../components/TransactionForm";
import type { OutLine } from "../components/TransactionForm";
import { Button, Chip, ErrorBanner, Field, H2, Modal, Panel, TextInput, useConfirm, useToast } from "../components/ui";
import PhotoGallery from "../components/PhotoGallery";
import { CustomValuesModal, displayValue } from "../components/CustomFields";
import type { CopyRow, Photo } from "../types";
import type { LibraryOrigin } from "./Biblioteca";

function CopyPhotosModal({ copy, index, name, number, onClose }: { copy: CopyRow; index: number; name: string; number: string; onClose: () => void }) {
  const { data: photos } = useAsync(() => api.photosList({ kind: "copy", id: copy.id }), [copy.id]);
  return (
    <Modal title={`Fotos del ejemplar #${index}`} onClose={onClose} width={420} dirty={false}>
      {photos && (
        <PhotoGallery
          target={{ kind: "copy", id: copy.id }}
          photos={photos as Photo[]}
          placeholder={{ id: copy.id, name, number, missing: false }}
        />
      )}
    </Modal>
  );
}

function ValuationModal({ cardId, current, onClose }: { cardId: number; current: number | null; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [valuedAt, setValuedAt] = useState(todayIso());
  const [source, setSource] = useState("Manual");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { bump } = useDataVersion();
  const toast = useToast();
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const c = parseEuros(value);
    if (c == null) return setError("Indica un importe válido (ejemplo: 15,00)");
    setBusy(true);
    try {
      await api.valuationAdd({ cardId, valueCents: c, source: source.trim() || null, valuedAt });
      bump();
      toast("Valoración guardada");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Nueva valoración"
      onClose={onClose}
      width={460}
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
        <Field label="Valor por unidad (€)" hint={current != null ? `Ahora: ${money(current)}` : undefined}>
          <TextInput autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="15,00" />
        </Field>
        <Field label="Fecha">
          <TextInput type="date" value={valuedAt} max={todayIso()} onChange={(e) => setValuedAt(e.target.value)} />
        </Field>
        <div className="col-span-2">
          <Field label="Origen" hint="Manual, venta vista en Todocolección, catálogo…">
            <TextInput value={source} onChange={(e) => setSource(e.target.value)} />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

export default function Carta() {
  const { id } = useParams();
  const cardId = Number(id);
  const navigate = useNavigate();
  // Si se llegó desde la Biblioteca, volver a la misma página, con los mismos filtros y desplazamiento.
  const library = (useLocation().state as { library?: LibraryOrigin } | null)?.library;
  const libraryTo = { pathname: "/biblioteca", search: library?.search ?? "" };
  const libraryState = library ? { ...library.state, restore: true } : undefined;
  const confirm = useConfirm();
  const toast = useToast();
  const { bump } = useDataVersion();
  const { data: card, error } = useAsync(() => api.cardGet(cardId), [cardId]);
  const [editing, setEditing] = useState(false);
  const [copyModal, setCopyModal] = useState<{ copy?: CopyRow } | null>(null);
  const [showDisposed, setShowDisposed] = useState(false);
  const [copyPhotos, setCopyPhotos] = useState<{ copy: CopyRow; index: number } | null>(null);
  const [wantOpen, setWantOpen] = useState(false);
  const [valuing, setValuing] = useState(false);
  const [selling, setSelling] = useState<OutLine[] | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const fieldsQ = useAsync(() => api.customFieldsList(), []);

  if (error) return <ErrorBanner error={error} />;
  if (!card) return <span className="text-sub">Cargando…</span>;

  const name = card.player ?? card.title ?? "Carta sin nombre";
  const cardFields = (fieldsQ.data ?? []).filter((f) => f.scope === "card");
  const copyFields = (fieldsQ.data ?? []).filter((f) => f.scope === "copy");
  const active = card.copies.filter((c) => !c.disposedAt);
  const disposed = card.copies.filter((c) => c.disposedAt);
  const shown = showDisposed ? card.copies : active;

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      bump();
      toast(msg);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const deleteCard = async () => {
    const ok = await confirm({
      title: "Eliminar carta",
      message: (
        <>
          Se eliminará <strong>{name} · Nº {card.number}</strong> del catálogo junto con sus {card.copies.length} ejemplares y su
          historial. Esta acción no se puede deshacer.
        </>
      ),
      confirm: "Eliminar",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.cardDelete(card.id);
      bump();
      toast("Carta eliminada");
      navigate(libraryTo, { state: libraryState });
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const meta = [
    { k: "Jugador", v: card.player ?? "—" },
    { k: "Colección", v: card.collection },
    { k: "Temporada", v: card.season ?? "—" },
    { k: "Editorial", v: card.publisher },
    { k: "Número", v: card.number },
    { k: "Tipo", v: card.cardType },
    { k: "Posición", v: card.position ?? "—" },
    { k: "Añadida", v: date(card.createdAt) },
  ];

  return (
    <>
      <nav aria-label="Ruta" className="flex flex-wrap gap-2 text-sub">
        <Link to={libraryTo} state={libraryState} className="link font-medium">
          Biblioteca
        </Link>
        <span aria-hidden>/</span>
        <Link to={`/biblioteca?coleccion=${card.collectionId}`} className="link font-medium">
          {collectionName({ name: card.collection, season: card.season })}
        </Link>
        <span aria-hidden>/</span>
        <span>Nº {card.number}</span>
      </nav>

      <div className="flex flex-wrap items-start gap-7">
        <section aria-label="Fotografías" className="flex max-w-[340px] min-w-[260px] flex-1 flex-col gap-3">
          <PhotoGallery
            target={{ kind: "card", id: card.id }}
            photos={card.photos}
            coverPhotoId={card.coverPhotoId}
            placeholder={{ id: card.id, name, number: card.number, missing: active.length === 0 }}
            acceptDrop={!copyPhotos && !copyModal && !editing && !valuing && !selling && !customOpen}
          />
        </section>

        <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-[22px]">
          <header className="flex flex-wrap items-start gap-4">
            <div className="flex min-w-[280px] flex-1 flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                <Chip gold>{card.cardType}</Chip>
                <Chip>
                  {active.length === 0
                    ? "No la tienes"
                    : `En colección · ${active.length} ${active.length === 1 ? "ejemplar" : "ejemplares"}`}
                </Chip>
                {active.length > 1 && <Chip>{active.length - 1} repetida{active.length > 2 ? "s" : ""}</Chip>}
                {card.valueCents != null && <Chip>Valor {money(card.valueCents)}</Chip>}
                {card.wanted && (
                  <button type="button" onClick={() => setWantOpen(true)} className="cursor-pointer rounded-md border-0 bg-chip px-2.5 py-[3px] text-xs font-semibold text-gold">
                    ★ En la wantlist · prioridad {["alta", "media", "baja"][card.wanted.priority - 1]}
                    {card.wanted.maxPriceCents != null ? ` · máx. ${money(card.wanted.maxPriceCents)}` : ""}
                  </button>
                )}
              </div>
              <h1 className="m-0 font-display text-[32px] leading-tight font-extrabold">{name}</h1>
              <span className="text-sub">
                {collectionName({ name: card.collection, season: card.season })} · {card.publisher} · Nº {card.number}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {!card.wanted && (
                <Button onClick={() => setWantOpen(true)} title="Añadir a la wantlist">
                  ☆ Wantlist
                </Button>
              )}
              <Button onClick={() => setEditing(true)}>Editar</Button>
              <Button variant="danger" onClick={deleteCard}>
                Eliminar
              </Button>
              <Button variant="primary" onClick={() => setCopyModal({})}>
                + Añadir ejemplar
              </Button>
            </div>
          </header>

          <section
            aria-label="Datos de la carta"
            className="grid grid-cols-2 gap-px xl:grid-cols-4 overflow-hidden rounded-xl border border-line bg-line"
          >
            {meta.map((m) => (
              <div key={m.k} className="flex flex-col gap-[3px] bg-panel px-4 py-3.5">
                <span className="text-[11px] font-semibold tracking-[0.08em] text-sub uppercase">{m.k}</span>
                <span className="font-medium">{m.v}</span>
              </div>
            ))}
          </section>

          {card.notes && (
            <Panel>
              <span className="text-[11px] font-semibold tracking-[0.08em] text-sub uppercase">Notas</span>
              <p className="m-0 mt-1 whitespace-pre-wrap">{card.notes}</p>
            </Panel>
          )}

          <section className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <H2>Características personalizadas</H2>
              <Link to="/configuracion" className="link text-[13px] font-medium">
                Gestionar campos
              </Link>
            </div>
            {cardFields.length === 0 ? (
              <span className="text-sub">
                Aún no has creado ningún campo. Créalos en Configuración (acabado, numerada, idioma…) y aparecerán aquí.
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {cardFields.map((f) => {
                  const v = card.custom.find((x) => x.fieldId === f.id && x.entityId === card.id);
                  return v ? (
                    <span key={f.id} className="inline-flex gap-1.5 rounded-lg border border-line bg-panel px-3 py-2">
                      <span className="text-sub">{f.name}</span>
                      <span className="font-semibold">{displayValue(f, v.value)}</span>
                    </span>
                  ) : null;
                })}
                <button
                  type="button"
                  onClick={() => setCustomOpen(true)}
                  className="min-h-10 cursor-pointer rounded-lg border border-dashed border-line2 bg-transparent px-3 text-gold"
                >
                  {card.custom.some((x) => x.entityId === card.id && cardFields.some((f) => f.id === x.fieldId)) ? "Editar características" : "+ Añadir característica"}
                </button>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <H2>Ejemplares</H2>
              {disposed.length > 0 && (
                <button type="button" className="cursor-pointer border-0 bg-transparent text-[13px] text-gold" onClick={() => setShowDisposed((v) => !v)}>
                  {showDisposed ? "Ocultar dados de baja" : `Ver ${disposed.length} dado${disposed.length > 1 ? "s" : ""} de baja`}
                </button>
              )}
            </div>
            {shown.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line2 px-5 py-6 text-sub">
                No tienes ningún ejemplar de esta carta.{" "}
                <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-gold" onClick={() => setCopyModal({})}>
                  Añadir uno
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-line bg-panel">
                <table className="w-full min-w-[720px] border-collapse text-left">
                  <thead>
                    <tr className="text-xs text-sub">
                      <th className="px-3 py-3 font-semibold">Ejemplar</th>
                      <th className="px-3 py-3 font-semibold">Estado</th>
                      <th className="px-3 py-3 font-semibold">Destino</th>
                      <th className="px-3 py-3 font-semibold">Adquisición</th>
                      <th className="px-3 py-3 text-right font-semibold">Coste</th>
                      <th className="px-3 py-3 text-right font-semibold">Valor</th>
                      <th className="px-3 py-3 text-right font-semibold">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((cp, i) => (
                      <tr key={cp.id} className={`border-t border-line ${cp.disposedAt ? "text-mute" : ""}`}>
                        <td className="px-3 py-3.5 whitespace-nowrap font-semibold">
                          #{i + 1}
                          {i === 0 && !cp.disposedAt ? " · principal" : ""}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap">
                          {cp.condition}
                          {cp.location && <span className="block text-xs text-sub">{cp.location}</span>}
                          {copyFields.some((f) => card.custom.some((x) => x.fieldId === f.id && x.entityId === cp.id)) && (
                            <span className="block max-w-[260px] text-xs whitespace-normal text-sub">
                              {copyFields
                                .map((f) => {
                                  const v = card.custom.find((x) => x.fieldId === f.id && x.entityId === cp.id);
                                  return v ? `${f.name}: ${displayValue(f, v.value)}` : null;
                                })
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap">
                          {cp.disposedAt
                            ? `${cp.disposedVia ? TX_LABEL[cp.disposedVia] : "Baja"} · ${date(cp.disposedAt)}${cp.soldCents != null ? ` · ${money(cp.soldCents)}` : ""}`
                            : DESTINATION_LABEL[cp.destination]}
                          {cp.askingPriceCents != null && !cp.disposedAt && (
                            <span className="text-sub"> · {(cp.askingPriceCents / 100).toFixed(2).replace(".", ",")} €</span>
                          )}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap">
                          {cp.acquiredVia && cp.acquiredAt ? `${TX_LABEL[cp.acquiredVia]} · ` : cp.acquiredVia ? TX_LABEL[cp.acquiredVia] : ""}
                          {cp.acquiredAt || !cp.acquiredVia ? date(cp.acquiredAt) : ""}
                        </td>
                        <td className="px-3 py-3.5 whitespace-nowrap text-right">{cp.costCents != null ? money(cp.costCents) : "—"}</td>
                        <td className="px-3 py-3.5 whitespace-nowrap text-right">{!cp.disposedAt && card.valueCents != null ? money(card.valueCents) : "—"}</td>
                        <td className="px-3 py-3.5 whitespace-nowrap text-right">
                          <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-soft" onClick={() => setCopyPhotos({ copy: cp, index: i + 1 })}>
                            Fotos{cp.photos > 0 ? ` (${cp.photos})` : ""}
                          </button>
                          {!cp.disposedAt && (
                            <>
                              <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-gold" onClick={() => setCopyModal({ copy: cp })}>
                                Editar
                              </button>
                              <button
                                type="button"
                                className="cursor-pointer border-0 bg-transparent px-2 text-soft"
                                title="Registrar la venta o el cambio de este ejemplar"
                                onClick={() => setSelling([{ copyId: cp.id, cardId: card.id, label: `${name} · ${card.cardType} · Nº ${card.number} · ${cp.condition}` }])}
                              >
                                Vender
                              </button>
                            </>
                          )}
                          {cp.disposedAt && (
                            <button
                              type="button"
                              className="cursor-pointer border-0 bg-transparent px-2 text-neg"
                              onClick={async () => {
                                if (
                                  await confirm({
                                    title: "Eliminar ejemplar",
                                    message: "Se borra definitivamente el registro de este ejemplar dado de baja.",
                                    confirm: "Eliminar",
                                    danger: true,
                                  })
                                )
                                  act(() => api.copyDelete(cp.id), "Ejemplar eliminado");
                              }}
                            >
                              Eliminar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-start gap-4">
            <Panel className="flex min-w-[280px] flex-[1_1_300px] flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <H2>Valoraciones</H2>
                <Button className="min-h-9 px-3 text-[13px]" onClick={() => setValuing(true)}>
                  + Nueva valoración
                </Button>
              </div>
              {card.valuations.length === 0 && <span className="text-sub">Sin valorar. El valor se usa en Economía y en el Dashboard.</span>}
              {card.valuations.map((v, i) => (
                <div key={v.id} className="group flex items-center gap-3 border-t border-line py-2">
                  <span className="min-w-0 flex-1">
                    {date(v.valuedAt)} <span className="text-sub">· {v.source}</span>
                    {i === 0 && <span className="ml-2 text-xs text-gold">vigente</span>}
                  </span>
                  <span className="font-display font-semibold">{money(v.valueCents)}</span>
                  <button
                    type="button"
                    aria-label="Eliminar valoración"
                    className="cursor-pointer border-0 bg-transparent px-1 text-sub opacity-0 group-hover:opacity-100 hover:text-neg focus:opacity-100"
                    onClick={async () => {
                      if (
                        await confirm({
                          title: "Eliminar valoración",
                          message: `Se eliminará la valoración de ${money(v.valueCents)} del ${date(v.valuedAt)}.`,
                          confirm: "Eliminar",
                          danger: true,
                        })
                      )
                        act(() => api.valuationDelete(v.id), "Valoración eliminada");
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
              <span className="text-xs text-mute">Sin consulta de precios de mercado: los valores son los que anotas tú.</span>
            </Panel>
            <Panel className="flex min-w-[280px] flex-[1_1_300px] flex-col gap-2.5">
              <H2>Historial</H2>
              {card.history.length === 0 && <span className="text-sub">Sin movimientos.</span>}
              {card.history.map((h) => (
                <div key={h.id} className="flex gap-3 border-t border-line py-2">
                  <span className="w-[100px] flex-none text-sub">{date(h.at)}</span>
                  <span className="min-w-0 flex-1">{h.text}</span>
                </div>
              ))}
            </Panel>
          </div>
        </div>
      </div>

      {editing && <CardFormModal card={card} onClose={() => setEditing(false)} />}
      {wantOpen && <WantFormModal cardId={card.id} cardName={`${name} · Nº ${card.number}`} entry={card.wanted} onClose={() => setWantOpen(false)} />}
      {copyPhotos && (
        <CopyPhotosModal copy={copyPhotos.copy} index={copyPhotos.index} name={name} number={card.number} onClose={() => setCopyPhotos(null)} />
      )}
      {copyModal && <CopyFormModal cardId={card.id} copy={copyModal.copy} customValues={card.custom} onClose={() => setCopyModal(null)} />}
      {customOpen && <CustomValuesModal fields={cardFields} values={card.custom} cardId={card.id} onClose={() => setCustomOpen(false)} />}
      {valuing && <ValuationModal cardId={card.id} current={card.valueCents} onClose={() => setValuing(false)} />}
      {selling && <TransactionFormModal kind="venta" presetOut={selling} onClose={() => setSelling(null)} />}
    </>
  );
}
