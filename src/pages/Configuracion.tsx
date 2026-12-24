import { CustomFieldsPanel } from "../components/CustomFields";
import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { bytes, num } from "../lib/format";
import { Button, Field, H2, PageHeader, Panel, TextInput, useToast } from "../components/ui";
import type { AppInfo } from "../types";

function PhotoSettingsPanel() {
  const toast = useToast();
  const { bump } = useDataVersion();
  const settings = useAsync(() => api.settingsGet(), []);
  const usage = useAsync(() => api.storageUsage(), []);
  const [maxSide, setMaxSide] = useState("");
  const [quality, setQuality] = useState(85);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (settings.data) {
      setMaxSide(String(settings.data.maxSide));
      setQuality(settings.data.quality);
    }
  }, [settings.data]);

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      toast(await fn());
      bump();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const u = usage.data;
  return (
    <Panel className="flex flex-col gap-4">
      <H2>Fotografías</H2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
        <Field label="Lado mayor (px)" hint="Las fotos más grandes se reducen al guardarlas.">
          <TextInput type="number" min={400} max={8000} step={100} value={maxSide} onChange={(e) => setMaxSide(e.target.value)} />
        </Field>
        <Field label={`Calidad WebP · ${quality}`} hint="85 es un buen equilibrio entre nitidez y tamaño.">
          <input type="range" min={40} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} className="min-h-11 accent-gold" />
        </Field>
        <div className="flex items-end">
          <Button
            variant="primary"
            disabled={!!busy}
            onClick={() =>
              run("save", async () => {
                await api.settingsSet({ maxSide: Number(maxSide), quality });
                return "Ajustes guardados (se aplican a las fotos nuevas)";
              })
            }
          >
            Guardar ajustes
          </Button>
        </div>
      </div>
      {u && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-px overflow-hidden rounded-xl border border-line bg-line">
          {[
            { k: "Fotografías", v: num(u.photos) },
            { k: "Originales", v: bytes(u.photoBytes) },
            { k: "Miniaturas", v: bytes(u.thumbBytes) },
            { k: "Base de datos", v: bytes(u.dbBytes) },
          ].map((r) => (
            <div key={r.k} className="flex flex-col gap-[3px] bg-panel px-4 py-3.5">
              <span className="text-[11px] font-semibold tracking-[0.08em] text-sub uppercase">{r.k}</span>
              <span className="font-medium">{r.v}</span>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!!busy}
          onClick={() =>
            run("thumbs", async () => {
              const r = await api.thumbsRebuild();
              return r.failed.length ? `${r.rebuilt} miniaturas regeneradas · ${r.failed.length} con errores` : `${r.rebuilt} miniaturas regeneradas`;
            })
          }
        >
          {busy === "thumbs" ? "Regenerando…" : "Regenerar miniaturas"}
        </Button>
        <Button
          disabled={!!busy}
          onClick={() =>
            run("vacuum", async () => {
              await api.dbCompact();
              return "Base de datos compactada";
            })
          }
        >
          {busy === "vacuum" ? "Compactando…" : "Compactar base de datos"}
        </Button>
      </div>
    </Panel>
  );
}

export default function Configuracion({ info }: { info: AppInfo | null }) {
  const rows: { k: string; v: string }[] = info
    ? [
        { k: "Carpeta de datos", v: info.dataDir },
        { k: "Modalidad", v: info.portable ? "Portable (datos junto al ejecutable)" : "Instalada (por usuario)" },
        { k: "Base de datos", v: `culecards.db · ${bytes(info.dbBytes)}` },
        { k: "Versión de la aplicación", v: info.version },
        { k: "Esquema de base de datos", v: `${info.schemaVersion} (esperado ${info.expectedSchemaVersion})` },
      ]
    : [];
  return (
    <>
      <PageHeader title="Configuración" subtitle="Datos locales y privacidad" />
      <Panel className="flex flex-col gap-3">
        <H2>Almacenamiento</H2>
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-line bg-line">
          {rows.map((r, i) => (
            <div key={r.k} className={`flex flex-col gap-[3px] bg-panel px-4 py-3.5 ${i === 0 ? "col-span-2" : ""}`}>
              <span className="text-[11px] font-semibold tracking-[0.08em] text-sub uppercase">{r.k}</span>
              <span className="font-medium break-all">{r.v}</span>
            </div>
          ))}
        </div>
        <span className="text-xs text-sub">
          Todo se guarda en esta carpeta: base de datos SQLite, fotografías y copias. Para usar la modalidad portable, coloca un
          archivo vacío llamado <code>portable.flag</code> junto a <code>CuleCards.exe</code>.
        </span>
      </Panel>
      <Panel className="flex flex-col gap-2">
        <H2>Privacidad</H2>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-soft">
          <li>La aplicación no abre ninguna conexión a Internet.</li>
          <li>Sin telemetría, sin analítica y sin cuenta.</li>
          <li>Las tipografías van incluidas en la aplicación.</li>
        </ul>
      </Panel>
      <PhotoSettingsPanel />
      <CustomFieldsPanel />
      <Panel className="flex flex-col gap-2">
        <H2>Próximamente</H2>
        <span className="text-sub">Mover la carpeta de datos a otra ubicación desde la aplicación.</span>
      </Panel>
    </>
  );
}
