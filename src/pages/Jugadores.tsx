import { collectionName } from "../lib/report";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion, useDebounced } from "../lib/hooks";
import { num } from "../lib/format";
import { usePhotoUrl } from "../lib/photos";
import { PlayerFormModal } from "../components/forms";
import { Avatar, Button, CardThumb, Empty, ErrorBanner, PageHeader, SearchBox, useConfirm, useToast } from "../components/ui";
import type { Player, PlayerCursor } from "../types";

const PAGE = 25;

export default function Jugadores() {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 200);
  const [cursors, setCursors] = useState<(PlayerCursor | null)[]>([null]);
  const [sel, setSel] = useState<number | null>(null);
  const [modal, setModal] = useState<{ player?: Player } | null>(null);
  const navigate = useNavigate();
  const url = usePhotoUrl();
  const confirm = useConfirm();
  const toast = useToast();
  const { bump } = useDataVersion();

  useEffect(() => setCursors([null]), [dq]);
  const cursor = cursors[cursors.length - 1];
  const page = useAsync(() => api.playersList(dq || null, cursor, PAGE), [dq, cursor]);
  const total = useAsync(() => api.playersCount(dq || null), [dq]);
  const items = page.data?.items ?? [];

  useEffect(() => {
    if (items.length && (sel === null || !items.some((p) => p.id === sel))) setSel(items[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.data]);

  const detail = useAsync(() => (sel ? api.playerGet(sel) : Promise.resolve(null)), [sel]);
  const d = detail.data;
  const pageIdx = cursors.length - 1;

  const remove = async (p: Player) => {
    const ok = await confirm({
      title: "Eliminar jugador",
      message:
        p.cards > 0
          ? `«${p.name}» tiene ${p.cards} cartas. Las cartas se conservan, pero quedarán sin jugador asignado.`
          : `¿Eliminar a «${p.name}»?`,
      confirm: "Eliminar",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.playerDelete(p.id);
      setSel(null);
      bump();
      toast("Jugador eliminado");
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  return (
    <>
      <PageHeader title="Jugadores" subtitle={`${num(total.data ?? 0)} jugadores en tu catálogo`}>
        <SearchBox value={q} onChange={setQ} placeholder="Buscar jugador…" />
        <Button variant="primary" onClick={() => setModal({})}>
          + Nuevo jugador
        </Button>
      </PageHeader>
      <ErrorBanner error={page.error} />

      {page.data && items.length === 0 && !dq ? (
        <Empty title="Sin jugadores">
          <span>Los jugadores se crean automáticamente al añadir cartas, o puedes darlos de alta aquí.</span>
        </Empty>
      ) : (
        <div className="flex flex-wrap items-start gap-5">
          <section aria-label="Listado de jugadores" className="flex min-w-0 flex-[3_1_480px] flex-col overflow-hidden rounded-xl border border-line bg-panel">
            <div className="flex gap-3 px-4 py-3 text-xs font-semibold text-sub">
              <span className="flex-1">Jugador</span>
              <span className="w-[130px]">Posición</span>
              <span className="w-[70px] text-right">Cartas</span>
              <span className="w-[70px] text-right">Tengo</span>
            </div>
            {items.length === 0 && <div className="border-t border-line px-4 py-6 text-sub">Sin resultados.</div>}
            {items.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={p.id === sel}
                onClick={() => setSel(p.id)}
                className={`flex min-h-14 cursor-pointer items-center gap-3 border-0 border-t border-line px-4 text-left text-ink ${p.id === sel ? "bg-chip" : "bg-transparent hover:bg-[#182040]"}`}
              >
                <span className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar id={p.id} name={p.name} />
                  <span className="truncate font-semibold">{p.name}</span>
                </span>
                <span className="w-[130px] truncate text-sub">{p.position ?? "—"}</span>
                <span className="w-[70px] text-right">{num(p.cards)}</span>
                <span className="w-[70px] text-right">{num(p.owned)}</span>
              </button>
            ))}
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-sub">
              <span>
                {items.length > 0
                  ? `${num(pageIdx * PAGE + 1)}–${num(pageIdx * PAGE + items.length)} de ${num(total.data ?? 0)}`
                  : ""}
              </span>
              <div className="flex gap-1.5">
                <Button disabled={pageIdx === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>
                  Anterior
                </Button>
                <Button
                  disabled={!page.data?.nextCursor}
                  onClick={() => page.data?.nextCursor && setCursors((c) => [...c, page.data!.nextCursor])}
                >
                  Siguiente
                </Button>
              </div>
            </div>
          </section>

          {d && (
            <aside aria-label="Ficha del jugador" className="flex min-w-0 flex-[2_1_320px] flex-col gap-[18px] rounded-xl border border-line bg-panel p-[22px]">
              <div className="flex items-center gap-4">
                <Avatar id={d.player.id} name={d.player.name} size={64} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <h2 className="m-0 font-display text-[22px] font-extrabold">{d.player.name}</h2>
                  <span className="text-sub">
                    {d.player.position ?? "Sin posición"}
                    {d.player.firstYear ? ` · ${d.player.firstYear}–${d.player.lastYear ?? "hoy"}` : ""}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {[
                  { v: d.player.cards, l: "Cartas" },
                  { v: d.player.owned, l: "Las tengo" },
                  { v: d.player.cards - d.player.owned, l: "Me faltan" },
                ].map((s) => (
                  <div key={s.l} className="flex flex-col rounded-[10px] bg-bg p-3">
                    <span className="font-display text-xl font-bold">{num(s.v)}</span>
                    <span className="text-xs text-sub">{s.l}</span>
                  </div>
                ))}
              </div>
              {d.player.notes && <p className="m-0 whitespace-pre-wrap text-soft">{d.player.notes}</p>}
              <h3 className="m-0 font-display text-[15px] font-bold">Cartas por colección</h3>
              {d.cards.length === 0 && <span className="text-sub">Sin cartas todavía.</span>}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-2.5">
                {d.cards.slice(0, 24).map((c) => (
                  <Link key={c.id} to={`/carta/${c.id}`} className="flex flex-col gap-1.5 text-ink no-underline">
                    <CardThumb
                      src={url(c.cover)}
                      id={c.id}
                      name={d.player.name}
                      number={c.number}
                      footer={c.copies > 0 ? "En colección" : "Falta"}
                      missing={c.copies === 0}
                      size="sm"
                    />
                    <span className="text-xs leading-tight">
                      {collectionName({ name: c.collection, season: c.season })}
                    </span>
                  </Link>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button className="flex-1" onClick={() => navigate(`/biblioteca?jugador=${d.player.id}`)}>
                  Ver todas sus cartas
                </Button>
                <Button onClick={() => setModal({ player: d.player })}>Editar</Button>
                <Button variant="danger" onClick={() => remove(d.player)}>
                  Eliminar
                </Button>
              </div>
            </aside>
          )}
        </div>
      )}

      {modal && <PlayerFormModal player={modal.player} onClose={() => setModal(null)} />}
    </>
  );
}
