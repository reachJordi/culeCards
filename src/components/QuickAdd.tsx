import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import { useAsync, useDataVersion, useDebounced } from "../lib/hooks";
import { num, todayIso } from "../lib/format";
import { collectionName } from "../lib/report";
import { Button, ErrorBanner, Field, Modal, Select, TextArea, TextInput, useToast } from "./ui";
import type { QuickRow, QuickStatus } from "../types";

const STATUS: Record<QuickStatus, { label: string; color: string }> = {
  nueva: { label: "Nueva", color: "text-pos" },
  existente: { label: "Ya existe", color: "text-sub" },
  repetida: { label: "Repetida", color: "text-sub" },
  error: { label: "Revisar", color: "text-neg" },
};

/** Alta de muchas cartas de una colección a partir de un texto pegado. */
export function QuickAddModal({ defaultCollectionId, onClose }: { defaultCollectionId?: number; onClose: () => void }) {
  const { bump } = useDataVersion();
  const toast = useToast();
  const collections = useAsync(() => api.collectionsList(), []);
  const [picked, setPicked] = useState(defaultCollectionId ? String(defaultCollectionId) : "");
  const collectionId = Number(picked || collections.data?.[0]?.id || 0);
  const collection = collections.data?.find((c) => c.id === collectionId);
  const [text, setText] = useState("");
  const [cardType, setCardType] = useState("Base");
  const [owned, setOwned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const key = JSON.stringify([collectionId, text, cardType]);
  const settled = useDebounced(key, 250);
  const [preview, setPreview] = useState<{ key: string; rows: QuickRow[] } | null>(null);
  useEffect(() => {
    if (settled !== key || !collectionId) return;
    let alive = true;
    api
      .quickAddPreview(collectionId, text, cardType)
      .then((rows) => alive && (setPreview({ key, rows }), setError(null)))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, key]);

  const rows = preview?.rows ?? [];
  const n = (s: QuickStatus) => rows.filter((r) => r.status === s).length;
  const created = n("nueva");
  const errors = n("error");
  const skipped = n("existente") + n("repetida");
  const after = (collection?.catalogCards ?? 0) + created;
  const tooMany = !!collection?.totalCards && created > 0 && after > collection.totalCards;
  const ready = preview?.key === key && created > 0 && errors === 0;

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const total = await api.quickAddCommit({ collectionId, text, cardType, owned, acquiredAt: owned ? todayIso() : null });
      bump();
      toast(total === 1 ? "1 carta añadida" : `${num(total)} cartas añadidas`);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Alta rápida"
      onClose={onClose}
      dirty={text.trim() !== ""}
      width={720}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={!ready || busy} onClick={save}>
            {created === 1 ? "Añadir 1 carta" : created ? `Añadir ${num(created)} cartas` : "Añadir cartas"}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-[2fr_1fr] gap-4">
        <Field label="Colección">
          <Select value={collectionId || ""} onChange={(e) => setPicked(e.target.value)}>
            {(collections.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {collectionName(c)} · {c.publisher}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Tipo">
          <TextInput value={cardType} onChange={(e) => setCardType(e.target.value)} placeholder="Base" />
        </Field>
        <div className="col-span-2">
          <Field
            label="Cartas"
            hint="Número y nombre, una por línea o separadas por comas. También puedes pegar las columnas número y nombre de Excel. Para otro tipo, ponlo al final entre paréntesis."
          >
            <TextArea
              autoFocus
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"1 Ter Stegen\n2 Koundé\nLE5 Lamine Yamal (Edición limitada)"}
            />
          </Field>
        </div>
      </div>
      <label className="flex cursor-pointer items-center gap-3 font-medium">
        <input type="checkbox" checked={owned} onChange={(e) => setOwned(e.target.checked)} className="size-4 accent-gold" />
        Las tengo todas: añadir un ejemplar de cada carta nueva
      </label>

      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          <span aria-live="polite" className="text-sub">
            {created === 1 ? "1 nueva" : `${num(created)} nuevas`}
            {skipped > 0 && ` · ${num(skipped)} que no se añaden`}
            {errors > 0 && <span className="text-neg"> · {errors === 1 ? "1 por revisar" : `${num(errors)} por revisar`}</span>}
          </span>
          <div className="max-h-[260px] overflow-y-auto rounded-xl border border-line">
            <table className="w-full border-collapse text-left text-[13px]">
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={i ? "border-t border-line" : ""}>
                    <td className="w-24 px-3 py-2 font-display font-semibold">{r.number || "—"}</td>
                    <td className="px-3 py-2">
                      {r.name || r.text}
                      {r.cardType && r.cardType !== "Base" && <span className="text-sub"> · {r.cardType}</span>}
                      {r.newPlayer && <span className="text-gold"> · jugador nuevo</span>}
                      {r.message && <span className="block text-xs text-sub">{r.message}</span>}
                    </td>
                    <td className={`w-24 px-3 py-2 text-right font-semibold ${STATUS[r.status].color}`}>{STATUS[r.status].label}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {tooMany && (
        <span className="text-gold">
          Quedarían {num(after)} cartas y el tamaño de la colección es {num(collection!.totalCards!)}. Revisa la lista o corrige el tamaño en «Editar».
        </span>
      )}
      <ErrorBanner error={error} />
    </Modal>
  );
}
