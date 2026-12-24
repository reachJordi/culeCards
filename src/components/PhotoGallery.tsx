import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { api, errorText } from "../api";
import { useDataVersion } from "../lib/hooks";
import { bytes, initials, tone } from "../lib/format";
import { IMAGE_EXTENSIONS, ROLE_LABEL, usePhotoUrl } from "../lib/photos";
import { Button, Select, useConfirm, useToast } from "./ui";
import type { Photo, PhotoRole, PhotoTarget } from "../types";

const ROLES: PhotoRole[] = ["anverso", "reverso", "detalle"];

function nextRole(photos: Photo[]): PhotoRole {
  if (!photos.some((p) => p.role === "anverso")) return "anverso";
  if (!photos.some((p) => p.role === "reverso")) return "reverso";
  return "detalle";
}

export default function PhotoGallery({
  target,
  photos,
  coverPhotoId,
  placeholder,
  acceptDrop = true,
}: {
  target: PhotoTarget;
  photos: Photo[];
  coverPhotoId?: number | null;
  placeholder: { id: number; name: string; number: string; missing: boolean };
  acceptDrop?: boolean;
}) {
  const url = usePhotoUrl();
  const toast = useToast();
  const confirm = useConfirm();
  const { bump } = useDataVersion();
  const [selId, setSelId] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [zoom, setZoom] = useState(false);
  const busy = progress !== null;

  const sel = photos.find((p) => p.linkId === selId) ?? photos.find((p) => p.photoId === coverPhotoId) ?? photos[0];
  const total = photos.reduce((a, p) => a + p.bytes, 0);

  const addPaths = async (paths: string[]) => {
    const files = paths.filter((p) => IMAGE_EXTENSIONS.includes(p.split(".").pop()?.toLowerCase() ?? ""));
    if (files.length === 0) return toast("Formato no compatible: usa JPG, PNG, WebP, BMP, TIFF o GIF", "error");
    let current = [...photos];
    let added = 0;
    let lastLink: number | null = null;
    const errors: string[] = [];
    setProgress({ done: 0, total: files.length });
    for (const [i, f] of files.entries()) {
      try {
        const role = nextRole(current);
        const r = await api.photoAdd(target, f, role);
        if (!r.alreadyLinked) {
          added++;
          lastLink = r.linkId;
          current = [...current, { role } as Photo];
        }
      } catch (e) {
        errors.push(`${f.split(/[\\/]/).pop()}: ${errorText(e)}`);
      }
      setProgress({ done: i + 1, total: files.length });
    }
    setProgress(null);
    if (lastLink) setSelId(lastLink);
    bump();
    if (added) toast(added === 1 ? "Fotografía añadida" : `${added} fotografías añadidas`);
    if (files.length - added - errors.length > 0) toast("Alguna foto ya estaba añadida y se ha omitido");
    errors.forEach((e) => toast(e, "error"));
  };

  const pick = async () => {
    const res = await open({ multiple: true, directory: false, filters: [{ name: "Imágenes", extensions: IMAGE_EXTENSIONS }] });
    if (!res) return;
    addPaths(Array.isArray(res) ? res : [res]);
  };

  // Arrastrar y soltar archivos desde el Explorador.
  const addRef = useRef(addPaths);
  addRef.current = addPaths;
  useEffect(() => {
    if (!acceptDrop) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const t = e.payload.type;
        if (t === "enter" || t === "over") setDragOver(true);
        else if (t === "leave") setDragOver(false);
        else if (t === "drop") {
          setDragOver(false);
          if (e.payload.paths.length) addRef.current(e.payload.paths);
        }
      })
      .then((u) => (alive ? (unlisten = u) : u()));
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [acceptDrop]);

  useEffect(() => {
    if (!zoom) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setZoom(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [zoom]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      bump();
      toast(msg);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const remove = async (p: Photo) => {
    if (!(await confirm({ title: "Eliminar fotografía", message: "Se quitará esta fotografía. Si no se usa en ninguna otra carta, también se borrará el archivo.", confirm: "Eliminar", danger: true })))
      return;
    setSelId(null);
    act(() => api.photoRemove(p.linkId), "Fotografía eliminada");
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        className={`relative overflow-hidden rounded-[14px] ${dragOver && acceptDrop ? "ring-2 ring-gold" : ""}`}
        style={{ aspectRatio: "5 / 7" }}
      >
        {sel ? (
          <button type="button" onClick={() => setZoom(true)} className="size-full cursor-zoom-in border-0 bg-bg p-0" aria-label="Ampliar fotografía">
            <img src={url(sel.sha256, "full", sel.ext)} alt={ROLE_LABEL[sel.role]} decoding="async" className="size-full object-contain" />
          </button>
        ) : (
          <div
            className="flex size-full flex-col justify-between p-5"
            style={{
              background: placeholder.missing ? "#131A2E" : tone(placeholder.id),
              border: placeholder.missing ? "1px dashed #5A6790" : "1px solid rgba(255,255,255,0.18)",
              borderRadius: 14,
            }}
          >
            <span className="font-display text-base font-bold text-white">Nº {placeholder.number}</span>
            <span className="self-center font-display text-[84px] font-extrabold" style={{ color: placeholder.missing ? "#8C97B3" : "#fff" }}>
              {initials(placeholder.name)}
            </span>
            <span className="text-[13px] text-white">Sin fotografía · arrastra aquí una imagen</span>
          </div>
        )}
        {dragOver && acceptDrop && (
          <div className="absolute inset-0 flex items-center justify-center bg-[rgba(11,16,32,0.8)] font-display text-lg font-bold text-gold">
            Suelta para añadir
          </div>
        )}
        {busy && (
          <div className="absolute inset-0 flex items-center justify-center bg-[rgba(11,16,32,0.8)] font-medium">
            Procesando {progress.done + 1 > progress.total ? progress.total : progress.done + 1} de {progress.total}…
          </div>
        )}
      </div>

      <div className="grid grid-cols-4 gap-2">
        {photos.map((p) => (
          <button
            key={p.linkId}
            type="button"
            aria-pressed={sel?.linkId === p.linkId}
            aria-label={`Ver ${ROLE_LABEL[p.role]}`}
            onClick={() => setSelId(p.linkId)}
            className="relative cursor-pointer overflow-hidden rounded-lg bg-bg p-0"
            style={{ aspectRatio: "5 / 7", border: sel?.linkId === p.linkId ? "2px solid #F2C230" : "1px solid #2E3A60" }}
          >
            <img src={url(p.sha256)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            <span className="absolute inset-x-0 bottom-0 bg-[rgba(11,16,32,0.75)] py-0.5 text-[10px] text-white">
              {ROLE_LABEL[p.role]}
              {coverPhotoId === p.photoId ? " · portada" : ""}
            </span>
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={pick}
          className="cursor-pointer rounded-lg border border-dashed border-[#5A6790] bg-transparent text-[11px] text-sub hover:text-gold disabled:opacity-50"
          style={{ aspectRatio: "5 / 7" }}
        >
          + Foto
        </button>
      </div>

      {sel && (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Tipo de fotografía"
            value={sel.role}
            onChange={(e) => act(() => api.photoSetRole(sel.linkId, e.target.value as PhotoRole), "Tipo actualizado")}
            className="min-h-9 w-auto flex-1 bg-panel py-1"
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
          {target.kind === "card" && coverPhotoId !== sel.photoId && (
            <Button className="min-h-9 px-3" onClick={() => act(() => api.cardSetCover(target.id, sel.photoId), "Portada actualizada")}>
              Usar como portada
            </Button>
          )}
          <Button variant="danger" className="min-h-9 px-3" onClick={() => remove(sel)}>
            Eliminar
          </Button>
        </div>
      )}

      <span className="text-xs text-sub">
        {photos.length === 0
          ? "Añade fotos con «+ Foto» o arrastrándolas desde el Explorador. Se guardan como WebP en tu carpeta de datos, con miniatura para los listados."
          : `${photos.length} ${photos.length === 1 ? "archivo" : "archivos"} WebP · ${bytes(total)}${sel ? ` · ${sel.width}×${sel.height} px` : ""}`}
      </span>

      {zoom && sel && (
        <div className="fixed inset-0 z-[70] flex cursor-zoom-out items-center justify-center bg-[rgba(5,8,18,0.92)] p-6" onClick={() => setZoom(false)}>
          <img src={url(sel.sha256, "full", sel.ext)} alt={ROLE_LABEL[sel.role]} className="max-h-full max-w-full object-contain" />
        </div>
      )}
    </div>
  );
}
