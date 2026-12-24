import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { initials, num, pct, tone } from "../lib/format";
import { PublisherFormModal } from "../components/forms";
import { Button, Empty, ErrorBanner, H2, PageHeader, Panel, useConfirm, useToast } from "../components/ui";
import type { Publisher } from "../types";

const SHARE_COLORS = ["#F2C230", "#5B8DEF", "#D6457E", "#C9D1E4", "#4CCB8F", "#8C97B3"];

export default function Editoriales() {
  const { data, error } = useAsync(() => api.publishersList(), []);
  const [modal, setModal] = useState<{ publisher?: Publisher } | null>(null);
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const { bump } = useDataVersion();
  const pubs = data ?? [];
  const totalCols = pubs.reduce((a, p) => a + p.collections, 0);
  const owned = pubs.filter((p) => p.owned > 0).sort((a, b) => b.owned - a.owned);
  const ownedTotal = owned.reduce((a, p) => a + p.owned, 0);
  const share = [...owned.slice(0, 5), ...(owned.length > 5 ? [{ id: -1, name: "Otras", owned: owned.slice(5).reduce((a, p) => a + p.owned, 0) }] : [])];

  const remove = async (p: Publisher) => {
    if (!(await confirm({ title: "Eliminar editorial", message: `¿Eliminar «${p.name}»?`, confirm: "Eliminar", danger: true }))) return;
    try {
      await api.publisherDelete(p.id);
      bump();
      toast("Editorial eliminada");
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  return (
    <>
      <PageHeader title="Editoriales" subtitle={`${num(pubs.length)} editoriales · ${num(totalCols)} colecciones`}>
        <Button variant="primary" onClick={() => setModal({})}>
          + Nueva editorial
        </Button>
      </PageHeader>
      <ErrorBanner error={error} />

      {data && pubs.length === 0 && (
        <Empty title="Sin editoriales">
          <span>Panini, Topps, Mundicromo… También puedes crearlas al dar de alta una colección.</span>
        </Empty>
      )}

      {ownedTotal > 0 && (
        <Panel className="flex flex-col gap-3.5">
          <H2>Reparto de tus cartas</H2>
          <div role="img" aria-label={share.map((s) => `${s.name} ${pct(s.owned, ownedTotal)} %`).join(", ")} className="flex h-[18px] gap-[3px]">
            {share.map((s, i) => (
              <div key={s.id} className="rounded" style={{ flex: s.owned, background: SHARE_COLORS[i % SHARE_COLORS.length] }} />
            ))}
          </div>
          <div className="flex flex-wrap gap-5">
            {share.map((s, i) => (
              <span key={s.id} className="inline-flex items-center gap-2">
                <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: SHARE_COLORS[i % SHARE_COLORS.length] }} />
                <span>{s.name}</span>
                <span className="text-sub">{pct(s.owned, ownedTotal)} %</span>
              </span>
            ))}
          </div>
        </Panel>
      )}

      {pubs.length > 0 && (
        <section aria-label="Listado de editoriales" className="overflow-x-auto rounded-xl border border-line bg-panel">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="text-xs text-sub">
                <th className="px-5 py-3.5 font-semibold">Editorial</th>
                <th className="px-4 py-3.5 font-semibold">País</th>
                <th className="px-4 py-3.5 text-right font-semibold">Colecciones</th>
                <th className="px-4 py-3.5 text-right font-semibold">Cartas</th>
                <th className="px-4 py-3.5 font-semibold">Completado</th>
                <th className="px-5 py-3.5 text-right font-semibold">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {pubs.map((p) => {
                const pc = pct(p.owned, p.target);
                return (
                  <tr key={p.id} className="border-t border-line">
                    <td className="px-5 py-3.5">
                      <button
                        type="button"
                        onClick={() => navigate(`/biblioteca?editorial=${p.id}`)}
                        className="flex cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left text-ink"
                      >
                        <span
                          aria-hidden
                          className="flex size-9 flex-none items-center justify-center rounded-lg font-display text-[13px] font-extrabold text-white"
                          style={{ background: tone(p.id) }}
                        >
                          {initials(p.name)}
                        </span>
                        <span className="font-semibold">{p.name}</span>
                      </button>
                    </td>
                    <td className="px-4 py-3.5 text-sub">{p.country ?? "—"}</td>
                    <td className="px-4 py-3.5 text-right">{num(p.collections)}</td>
                    <td className="px-4 py-3.5 text-right">{num(p.cards)}</td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        <div aria-hidden className="h-2 min-w-20 flex-1 overflow-hidden rounded bg-line">
                          <div className="h-full rounded bg-gold" style={{ width: `${pc}%` }} />
                        </div>
                        <span className="w-10 text-right">{pc}%</span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-gold" onClick={() => setModal({ publisher: p })}>
                        Editar
                      </button>
                      {p.collections === 0 && (
                        <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-neg" onClick={() => remove(p)}>
                          Eliminar
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      {modal && <PublisherFormModal publisher={modal.publisher} onClose={() => setModal(null)} />}
    </>
  );
}
