import { collectionName } from "../lib/report";
import { useState } from "react";
import { Link } from "react-router-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useAsync, useDebounced } from "../lib/hooks";
import { initials, money, num, todayIso } from "../lib/format";
import { usePhotoUrl } from "../lib/photos";
import { CardFormModal, CopyFormModal, WantFormModal } from "../components/forms";
import { Button, Empty, ErrorBanner, Modal, PageHeader, SearchBox, useToast } from "../components/ui";
import type { Priority, WantItem } from "../types";

const PRIO_LABEL: Record<number, string> = { 1: "Prioridad alta", 2: "Prioridad media", 3: "Prioridad baja" };
const PRIO_COLOR: Record<number, string> = { 1: "#F2C230", 2: "#7FB0FF", 3: "#AEB8D0" };
const TABS: { id: Priority | null; label: string; key: "todas" | "alta" | "media" | "baja" }[] = [
  { id: null, label: "Todas", key: "todas" },
  { id: 1, label: "Alta", key: "alta" },
  { id: 2, label: "Media", key: "media" },
  { id: 3, label: "Baja", key: "baja" },
];

/** Buscar una carta del catálogo (o crearla) para añadirla a la wantlist. */
function AddWantModal({ onPick, onClose }: { onPick: (id: number, name: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 200);
  const [creating, setCreating] = useState(false);
  const res = useAsync(() => api.cardsList({ status: "falta", query: dq.trim() || undefined }, "jugador", null, 30), [dq]);
  const items = (res.data?.items ?? []).filter((c) => !c.wanted);
  if (creating) {
    return (
      <CardFormModal
        defaultOwned={false}
        onClose={() => setCreating(false)}
        onSaved={async (id) => {
          const c = await api.cardGet(id);
          onPick(id, c.player ?? c.title ?? `Nº ${c.number}`);
        }}
      />
    );
  }
  return (
    <Modal title="Añadir a la wantlist" onClose={onClose} width={600}>
      <SearchBox value={q} onChange={setQ} placeholder="Buscar entre las cartas que te faltan…" className="max-w-none" />
      <div className="flex max-h-[50vh] flex-col overflow-y-auto rounded-xl border border-line">
        {items.length === 0 && <span className="px-4 py-5 text-sub">{res.loading ? "Buscando…" : "No hay cartas que te falten con ese criterio."}</span>}
        {items.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onPick(c.id, c.name)}
            className="flex cursor-pointer items-center gap-3 border-0 border-b border-line bg-transparent px-4 py-2.5 text-left text-ink last:border-b-0 hover:bg-chip"
          >
            <span className="w-14 font-display font-semibold text-sub">Nº {c.number}</span>
            <span className="flex-1 font-semibold">{c.name}</span>
            <span className="text-sm text-sub">
              {c.cardType} · {collectionName({ name: c.collection, season: c.season })}
            </span>
          </button>
        ))}
      </div>
      <span className="text-sub">
        ¿No está en el catálogo?{" "}
        <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-gold" onClick={() => setCreating(true)}>
          Crear la carta
        </button>
      </span>
    </Modal>
  );
}

function WantCard({ w, onGot, onEdit }: { w: WantItem; onGot: () => void; onEdit: () => void }) {
  const url = usePhotoUrl();
  const src = url(w.cover);
  return (
    <article className="flex gap-4 rounded-xl border border-line bg-panel p-4">
      <Link to={`/carta/${w.cardId}`} className="w-[84px] flex-none no-underline" aria-label={`Ver ${w.name}`}>
        {src ? (
          <img src={src} alt="" loading="lazy" className="aspect-[5/7] w-full rounded-lg border border-dashed border-[#5A6790] object-cover" />
        ) : (
          <div className="flex aspect-[5/7] flex-col justify-between rounded-lg border border-dashed border-[#5A6790] bg-bg p-2">
            <span className="font-display text-[10px] font-semibold text-sub">Nº {w.number}</span>
            <span className="self-center font-display text-[22px] font-extrabold text-mute">{initials(w.name)}</span>
            <span className="text-[9px] text-sub">Sin foto</span>
          </div>
        )}
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="m-0 font-display text-base font-bold">{w.name}</h2>
            <span className="text-[13px] text-sub">
              Nº {w.number} · {w.cardType} · {collectionName({ name: w.collection, season: w.season })}
            </span>
          </div>
          <span className="flex-none rounded-md bg-chip px-[9px] py-[3px] text-[11px] font-semibold" style={{ color: PRIO_COLOR[w.priority] }}>
            {PRIO_LABEL[w.priority]}
          </span>
        </div>
        <div className="flex gap-5 text-[13px]">
          <span className="flex flex-col">
            <span className="text-sub">Pago máx.</span>
            <strong>{money(w.maxPriceCents)}</strong>
          </span>
          <span className="flex flex-col">
            <span className="text-sub">Último visto</span>
            <strong style={{ color: w.lastSeenCents != null && w.maxPriceCents != null && w.lastSeenCents <= w.maxPriceCents ? "#4CCB8F" : undefined }}>
              {money(w.lastSeenCents)}
            </strong>
          </span>
        </div>
        {(w.notes || w.owned > 0) && (
          <span className="text-[13px] text-sub">
            {w.owned > 0 && <span className="text-gold">Ya tienes {w.owned} · buscas otra. </span>}
            {w.notes}
          </span>
        )}
        <div className="mt-auto flex gap-2">
          <button type="button" onClick={onGot} className="min-h-11 flex-1 cursor-pointer rounded-[10px] border-0 bg-garnet font-semibold text-white hover:brightness-110">
            La he conseguido
          </button>
          <Button onClick={onEdit}>Editar</Button>
        </div>
      </div>
    </article>
  );
}

export default function Wantlist() {
  const [prio, setPrio] = useState<Priority | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ cardId: number; name: string; entry?: WantItem } | null>(null);
  const [got, setGot] = useState<WantItem | null>(null);
  const toast = useToast();
  const list = useAsync(() => api.wantlistList(prio), [prio]);
  const counts = useAsync(() => api.wantlistCounts(), []);
  const c = counts.data;

  const exportCsv = async () => {
    const path = await save({ defaultPath: `wantlist-${todayIso()}.csv`, filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    try {
      const n = await api.wantlistExportCsv(path);
      toast(`Wantlist exportada: ${n} cartas`);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  return (
    <>
      <PageHeader
        title="Wantlist"
        subtitle={c ? `${num(c.todas)} cartas buscadas${c.budgetCents ? ` · presupuesto máximo ${money(c.budgetCents)}` : ""}` : "…"}
      >
        <Button onClick={exportCsv} disabled={!c?.todas}>
          Exportar lista (CSV)
        </Button>
        <Button variant="primary" onClick={() => setAdding(true)}>
          + Añadir a la wantlist
        </Button>
      </PageHeader>
      <ErrorBanner error={list.error} />

      <div role="group" aria-label="Prioridad" className="flex flex-wrap gap-1.5 self-start rounded-xl border border-line bg-panel p-1">
        {TABS.map((t) => {
          const on = t.id === prio;
          return (
            <button
              key={t.key}
              type="button"
              aria-pressed={on}
              onClick={() => setPrio(t.id)}
              className={`min-h-10 cursor-pointer rounded-lg border-0 px-3.5 font-semibold ${on ? "bg-garnet text-white" : "bg-transparent text-soft hover:bg-chip"}`}
            >
              {t.label} <span className="font-normal">{c ? num(c[t.key]) : ""}</span>
            </button>
          );
        })}
      </div>

      {list.data && list.data.length === 0 && (
        <Empty title={prio ? "Nada con esta prioridad" : "Tu wantlist está vacía"}>
          <span>Apunta las cartas que buscas con la prioridad y lo máximo que pagarías por ellas.</span>
          {!prio && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              + Añadir la primera
            </Button>
          )}
        </Empty>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(330px,1fr))] gap-4">
        {(list.data ?? []).map((w) => (
          <WantCard key={w.cardId} w={w} onGot={() => setGot(w)} onEdit={() => setEditing({ cardId: w.cardId, name: w.name, entry: w })} />
        ))}
      </div>

      {adding && (
        <AddWantModal
          onClose={() => setAdding(false)}
          onPick={(cardId, name) => {
            setAdding(false);
            setEditing({ cardId, name });
          }}
        />
      )}
      {editing && <WantFormModal cardId={editing.cardId} cardName={editing.name} entry={editing.entry} onClose={() => setEditing(null)} />}
      {got && <CopyFormModal cardId={got.cardId} onClose={() => setGot(null)} />}
    </>
  );
}
