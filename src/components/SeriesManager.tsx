import { useState } from "react";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { num } from "../lib/format";
import { Button, ErrorBanner, Modal, TextInput, useConfirm, useToast } from "./ui";
import type { Series } from "../types";

/** Añadir, renombrar y quitar series. */
export function SeriesManagerModal({ onClose }: { onClose: () => void }) {
  const { data: series, error } = useAsync(() => api.seriesList(), []);
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [newName, setNewName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const { bump } = useDataVersion();
  const toast = useToast();
  const confirm = useConfirm();

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setErr(null);
    try {
      await fn();
      bump();
      toast(msg);
      return true;
    } catch (e) {
      setErr(errorText(e));
      return false;
    }
  };
  const add = async () => {
    if (await run(() => api.seriesSave({ name: newName }), `Serie «${newName.trim()}» creada`)) setNewName("");
  };
  const saveEdit = async () => {
    if (editing && (await run(() => api.seriesSave({ id: editing.id, name: editing.name }), "Serie renombrada"))) setEditing(null);
  };
  const remove = async (s: Series) => {
    const ok = await confirm({
      title: "Quitar serie",
      message: s.collections
        ? `Se quitará la serie «${s.name}». Sus ${num(s.collections)} colecciones no se borran: quedan sin serie.`
        : `Se quitará la serie «${s.name}».`,
      confirm: "Quitar",
      danger: true,
    });
    if (ok) run(() => api.seriesDelete(s.id), "Serie quitada");
  };

  const renaming = editing && series?.some((s) => s.id === editing.id && s.name !== editing.name);
  return (
    <Modal title="Series" onClose={onClose} width={520} dirty={!!newName.trim() || !!renaming} footer={<Button onClick={onClose}>Cerrar</Button>}>
      <span className="-mt-2 text-[13px] text-sub">Agrupan colecciones de una misma línea: Adrenalyn XL, Megacracks, Las Fichas de la Liga…</span>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <TextInput aria-label="Nueva serie" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nombre de la nueva serie" />
        <Button type="submit" variant="primary" disabled={!newName.trim()}>
          Añadir
        </Button>
      </form>
      <ErrorBanner error={err ?? error} />
      <div className="flex max-h-[50vh] flex-col overflow-y-auto rounded-xl border border-line">
        {series && series.length === 0 && <span className="px-4 py-4 text-sub">Aún no hay series.</span>}
        {(series ?? []).map((s) =>
          editing?.id === s.id ? (
            <form
              key={s.id}
              className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-b-0"
              onSubmit={(e) => {
                e.preventDefault();
                saveEdit();
              }}
            >
              <TextInput aria-label="Nombre de la serie" autoFocus value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className="min-h-9" />
              <Button type="submit" className="min-h-9 px-3 text-[13px]" variant="primary">
                Guardar
              </Button>
              <Button className="min-h-9 px-3 text-[13px]" onClick={() => setEditing(null)}>
                Cancelar
              </Button>
            </form>
          ) : (
            <div key={s.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
              <span className="min-w-0 flex-1 font-medium">{s.name}</span>
              <span className="text-[13px] text-sub">
                {s.collections} {s.collections === 1 ? "colección" : "colecciones"}
              </span>
              <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-gold" onClick={() => setEditing({ id: s.id, name: s.name })}>
                Editar
              </button>
              <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-sub hover:text-neg" onClick={() => remove(s)}>
                Quitar
              </button>
            </div>
          ),
        )}
      </div>
    </Modal>
  );
}
