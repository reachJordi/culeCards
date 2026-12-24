import { createContext, useContext } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

/** Carpeta de datos (de app_info); necesaria para construir las URL del protocolo de assets. */
export const DataDirCtx = createContext<string | null>(null);

export function usePhotoUrl() {
  const dir = useContext(DataDirCtx);
  return (sha: string | null | undefined, kind: "thumb" | "full" = "thumb", ext = "webp"): string | undefined => {
    if (!dir || !sha) return undefined;
    const sub = kind === "thumb" ? "thumbs" : "photos";
    const file = kind === "thumb" ? `${sha}.webp` : `${sha}.${ext}`;
    return convertFileSrc(`${dir}\\${sub}\\${sha.slice(0, 2)}\\${file}`);
  };
}

export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff", "gif"];

export const ROLE_LABEL: Record<string, string> = { anverso: "Anverso", reverso: "Reverso", detalle: "Detalle" };
