import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useDataVersion } from "../lib/hooks";
import { IMAGE_EXTENSIONS, usePhotoUrl } from "../lib/photos";
import { seasonShort, tone } from "../lib/format";
import { useToast } from "./ui";
import type { Collection } from "../types";

const SIZES = {
  sm: "h-[38px] w-7 text-[9px] rounded",
  md: "h-[86px] w-16 text-[13px] rounded-md",
  lg: "h-[168px] w-[124px] text-lg rounded-lg",
};

/** Elegir una imagen y ponerla como portada de la colección. */
export function useCoverPicker() {
  const { bump } = useDataVersion();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const pick = async (collectionId: number) => {
    const f = await open({ multiple: false, title: "Portada de la colección", filters: [{ name: "Imágenes", extensions: IMAGE_EXTENSIONS }] });
    if (typeof f !== "string") return null;
    setBusy(true);
    try {
      const sha = await api.collectionSetCover(collectionId, f);
      bump();
      toast("Portada guardada");
      return sha;
    } catch (e) {
      toast(errorText(e), "error");
      return null;
    } finally {
      setBusy(false);
    }
  };
  const remove = async (collectionId: number) => {
    try {
      await api.collectionRemoveCover(collectionId);
      bump();
      toast("Portada quitada");
      return true;
    } catch (e) {
      toast(errorText(e), "error");
      return false;
    }
  };
  return { pick, remove, busy };
}

/** Portada de la colección, o un marcador con la temporada si no tiene. Con `editable`, al pulsar se elige la imagen. */
export function CollectionCover({ c, size = "md", editable = false }: { c: Collection; size?: keyof typeof SIZES; editable?: boolean }) {
  const url = usePhotoUrl();
  const { pick, busy } = useCoverPicker();
  const src = url(c.cover);
  const inner = src ? (
    <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
  ) : (
    <span className="font-display font-extrabold text-white">{seasonShort(c.season)}</span>
  );
  const cls = `relative flex flex-none items-center justify-center overflow-hidden border border-white/15 ${SIZES[size]}`;
  if (!editable)
    return (
      <div aria-hidden className={cls} style={{ background: src ? "#0B1020" : tone(c.id) }}>
        {inner}
      </div>
    );
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => pick(c.id)}
      title={src ? "Cambiar la portada" : "Añadir portada"}
      aria-label={src ? `Cambiar la portada de ${c.name}` : `Añadir portada a ${c.name}`}
      className={`${cls} group cursor-pointer p-0`}
      style={{ background: src ? "#0B1020" : tone(c.id) }}
    >
      {inner}
      <span className="absolute inset-0 flex items-center justify-center bg-black/60 text-[11px] font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        {busy ? "…" : src ? "Cambiar" : "+ Portada"}
      </span>
    </button>
  );
}

/** Bloque de portada para el diálogo de edición de la colección. */
export function CoverField({ c }: { c: Collection }) {
  const [cover, setCover] = useState(c.cover);
  const { pick, remove, busy } = useCoverPicker();
  const live = { ...c, cover };
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line bg-bg/40 p-3">
      <CollectionCover c={live} />
      <div className="flex flex-col gap-2">
        <span className="text-[13px] text-sub">Portada del álbum o de la caja. Se guarda como las fotos de las cartas y entra en las copias de seguridad.</span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            className="min-h-9 cursor-pointer rounded-lg border border-line2 bg-transparent px-3 text-[13px] text-ink disabled:opacity-50"
            onClick={async () => {
              const sha = await pick(c.id);
              if (sha) setCover(sha);
            }}
          >
            {cover ? "Cambiar imagen…" : "Elegir imagen…"}
          </button>
          {cover && (
            <button
              type="button"
              className="min-h-9 cursor-pointer rounded-lg border-0 bg-transparent px-3 text-[13px] text-neg"
              onClick={async () => {
                if (await remove(c.id)) setCover(null);
              }}
            >
              Quitar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
