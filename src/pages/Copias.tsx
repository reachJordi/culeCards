import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { BACKUP_KIND, bytes, dateTime, num, relDate, todayIso } from "../lib/format";
import { Button, ErrorBanner, H2, PageHeader, Panel, ProgressBar, Select, useConfirm, useToast } from "../components/ui";
import type { BackupItem, BackupProgress, BackupSettings, VerifyReport } from "../types";

const FILTERS = [{ name: "Copia de CULÉ CARDS", extensions: ["ccbak"] }];

function Integrity({ b }: { b: BackupItem }) {
  if (b.broken) return <span className="text-neg">Archivo no válido</span>;
  if (b.verifiedOk === true) return <span className="text-pos" title={`Comprobada el ${dateTime(b.verifiedAt)}`}>Verificada</span>;
  if (b.verifiedOk === false) return <span className="text-neg">Falló la verificación</span>;
  return <span className="text-sub">Sin verificar</span>;
}

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-3">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-[18px] accent-gold" />
      <span>{children}</span>
    </label>
  );
}

function AutoPanel({ settings, dir }: { settings: BackupSettings; dir: string }) {
  const [s, setS] = useState(settings);
  const toast = useToast();
  const { bump } = useDataVersion();
  useEffect(() => setS(settings), [settings]);
  const apply = async (next: BackupSettings) => {
    setS(next);
    try {
      await api.backupSettingsSet(next);
      bump();
    } catch (e) {
      toast(errorText(e), "error");
      setS(settings);
    }
  };
  const pickDir = async () => {
    const d = await open({ directory: true, title: "Carpeta para las copias de seguridad" });
    if (typeof d === "string") apply({ ...s, dir: d });
  };
  return (
    <Panel className="flex flex-col gap-3.5">
      <H2>Copia automática</H2>
      <Toggle checked={s.auto} onChange={(v) => apply({ ...s, auto: v })}>
        Activada
      </Toggle>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Frecuencia</span>
          <Select value={s.frequency} disabled={!s.auto} onChange={(e) => apply({ ...s, frequency: e.target.value as BackupSettings["frequency"] })}>
            <option value="daily">Diaria, al abrir</option>
            <option value="weekly">Semanal, al abrir</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Conservar</span>
          <Select value={s.keep} disabled={!s.auto} onChange={(e) => apply({ ...s, keep: Number(e.target.value) })}>
            {[5, 10, 30].concat([5, 10, 30].includes(s.keep) ? [] : [s.keep]).map((k) => (
              <option key={k} value={k}>
                {k} copias
              </option>
            ))}
          </Select>
        </label>
      </div>
      <Toggle checked={s.beforeUpdate} onChange={(v) => apply({ ...s, beforeUpdate: v })}>
        Crear una copia antes de cada actualización
      </Toggle>
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">Carpeta de destino</span>
        <span className="text-[13px] break-all">{dir}</span>
        <div className="flex gap-2">
          <Button className="min-h-9 px-3 text-[13px]" onClick={pickDir}>
            Cambiar…
          </Button>
          {s.dir && (
            <Button className="min-h-9 px-3 text-[13px]" onClick={() => apply({ ...s, dir: "" })}>
              Usar la predeterminada
            </Button>
          )}
        </div>
        <span className="text-xs text-mute">Mejor en otro disco o en una memoria externa: así una avería del disco no se lleva también las copias.</span>
      </div>
    </Panel>
  );
}

export default function Copias() {
  const list = useAsync(() => api.backupList(), []);
  const { bump } = useDataVersion();
  const toast = useToast();
  const confirm = useConfirm();
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<{ path: string; label: string } | null>(null);
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [keepCurrent, setKeepCurrent] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.backupStatus().then((p) => p && setProgress(p));
    const un = listen<BackupProgress>("backup-progress", (e) => setProgress(e.payload));
    const un2 = listen("backup-auto", () => {
      setProgress(null);
      bump();
    });
    return () => {
      un.then((f) => f());
      un2.then((f) => f());
    };
  }, [bump]);

  const run = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      const msg = errorText(e);
      if (msg !== "Operación cancelada") setError(msg);
      else toast("Operación cancelada");
      return null;
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const createNow = async () => {
    const item = await run(() => api.backupCreate());
    if (item) {
      toast(`Copia creada y verificada · ${bytes(item.size)}`);
      bump();
    }
  };

  const exportFull = async () => {
    const path = await save({ defaultPath: `culecards-exportacion-${todayIso()}.ccbak`, filters: FILTERS });
    if (!path) return;
    const item = await run(() => api.exportFull(path));
    if (item) toast(`Colección exportada · ${bytes(item.size)}`);
  };

  const exportData = async () => {
    const path = await save({
      defaultPath: `culecards-${todayIso()}.xlsx`,
      filters: [
        { name: "Excel", extensions: ["xlsx"] },
        { name: "CSV (un archivo por hoja)", extensions: ["csv"] },
      ],
    });
    if (!path) return;
    const r = await run(() => api.exportTabular(path));
    if (r)
      toast(
        r.files.length > 1
          ? `Exportados ${r.files.length} archivos CSV: ${num(r.cards)} cartas y ${num(r.copies)} ejemplares`
          : `Excel exportado: ${num(r.cards)} cartas, ${num(r.copies)} ejemplares, ${num(r.transactions)} transacciones`,
      );
  };

  const startRestore = async (path: string, label: string) => {
    setTarget({ path, label });
    setReport(null);
    const r = await run(() => api.backupVerify(path));
    if (r) setReport(r);
    bump();
  };

  const pickFile = async () => {
    const f = await open({ multiple: false, filters: FILTERS, title: "Restaurar desde una copia" });
    if (typeof f === "string") startRestore(f, f.split(/[\\/]/).pop() ?? f);
  };

  const doRestore = async () => {
    if (!target) return;
    const ok = await confirm({
      title: "Sustituir los datos actuales",
      message: (
        <>
          Tu colección actual se sustituirá por la de <strong>{target.label}</strong>.
          {keepCurrent ? " Antes se guardará una copia de los datos actuales." : " No se guardará copia de los datos actuales: lo que no esté en la copia se perderá."}
        </>
      ),
      confirm: "Restaurar",
      danger: true,
    });
    if (!ok) return;
    const r = await run(() => api.backupRestore(target.path, keepCurrent));
    if (!r) return;
    setReport(r);
    if (r.ok) {
      toast("Datos restaurados. Recargando…");
      setTimeout(() => window.location.reload(), 900);
    }
  };

  const del = async (b: BackupItem) => {
    const ok = await confirm({
      title: "Borrar copia",
      message: `Se borrará definitivamente ${b.file} (${bytes(b.size)}). No se puede deshacer.`,
      confirm: "Borrar",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.backupDelete(b.path);
      toast("Copia borrada");
      if (target?.path === b.path) setTarget(null);
      bump();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const d = list.data;
  const items = d?.items ?? [];
  const last = items.find((b) => !b.broken);
  const avg = items.length ? d!.totalBytes / items.length : d?.dataBytes ?? 0;
  const nextLabel = (() => {
    if (!d?.settings.auto) return { value: "Desactivada", note: "Actívala en «Copia automática»" };
    if (!d.nextAuto) return { value: "—", note: "" };
    const n = new Date(d.nextAuto);
    const today = new Date();
    if (n <= today) return { value: "Al abrir", note: "En el próximo arranque" };
    const diff = Math.round((new Date(n.toDateString()).getTime() - new Date(today.toDateString()).getTime()) / 86400000);
    return { value: diff === 1 ? "Mañana" : `En ${diff} días`, note: "Al abrir la aplicación" };
  })();
  const kpis = d
    ? [
        {
          label: "Última copia",
          value: last ? relDate(last.createdAt).split(" · ")[0] : "Ninguna",
          note: last ? `${BACKUP_KIND[last.kind]?.label ?? last.kind}${last.verifiedOk ? " · verificada" : ""}` : "Crea la primera ahora",
          color: last ? "#4CCB8F" : "#FF9C8A",
        },
        { label: "Próxima copia", ...nextLabel, color: "#EEF1F8" },
        { label: "Copias guardadas", value: num(items.length), note: `${bytes(d.totalBytes)} en la carpeta de copias`, color: "#EEF1F8" },
        {
          label: "Espacio libre",
          value: d.freeBytes != null ? bytes(d.freeBytes) : "—",
          note:
            d.freeBytes != null && avg > 0
              ? d.freeBytes / avg > 1000
                ? "Suficiente para más de 1.000 copias"
                : `Suficiente para ${num(Math.floor(d.freeBytes / avg))} copias`
              : "",
          color: "#EEF1F8",
        },
      ]
    : [];

  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const opLabel = progress?.op === "restore" ? "Restaurando" : progress?.op === "verify" ? "Verificando" : "Creando copia";

  return (
    <>
      <PageHeader title="Copias de seguridad" subtitle="Cada copia incluye la base de datos y todas las fotografías">
        <Button onClick={pickFile} disabled={busy}>
          Restaurar desde archivo…
        </Button>
        <Button variant="primary" onClick={createNow} disabled={busy}>
          Crear copia ahora
        </Button>
      </PageHeader>
      <ErrorBanner error={error ?? list.error} />

      {progress && (
        <div role="status" className="flex flex-wrap items-center gap-4 rounded-xl border border-gold/40 bg-panel px-5 py-3.5">
          <span className="font-semibold">
            {opLabel}
            {progress.kind === "automatica" ? " automática" : ""} · {progress.phase}
          </span>
          <div className="min-w-[200px] flex-1">
            <ProgressBar value={pct} />
          </div>
          <span className="text-sub">{progress.total > 1 ? `${num(progress.done)} de ${num(progress.total)}` : ""}</span>
          {progress.op !== "restore" && (
            <Button className="min-h-9 px-3 text-[13px]" onClick={() => api.backupCancel()}>
              Cancelar
            </Button>
          )}
        </div>
      )}

      <section aria-label="Estado" className="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-4">
        {kpis.map((k) => (
          <div key={k.label} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-5 py-[18px]">
            <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{k.label}</span>
            <span className="font-display text-[26px] font-bold" style={{ color: k.color }}>
              {k.value}
            </span>
            <span className="text-[13px] text-sub">{k.note}</span>
          </div>
        ))}
      </section>

      <div className="flex flex-wrap items-start gap-4">
        <section className="flex min-w-0 flex-[3_1_560px] flex-col overflow-hidden rounded-xl border border-line bg-panel">
          <h2 className="m-0 px-5 py-4 font-display text-[17px] font-bold">Copias disponibles</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-left">
              <thead>
                <tr className="text-xs text-sub">
                  <th className="px-5 py-2.5 font-semibold">Fecha</th>
                  <th className="px-3 py-2.5 font-semibold">Origen</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Tamaño</th>
                  <th className="px-3 py-2.5 font-semibold">Integridad</th>
                  <th className="px-5 py-2.5 text-right font-semibold">
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {d && items.length === 0 && (
                  <tr className="border-t border-line">
                    <td colSpan={5} className="px-5 py-6 text-sub">
                      Aún no hay copias en esta carpeta. Pulsa «Crear copia ahora».
                    </td>
                  </tr>
                )}
                {items.map((b) => {
                  const k = BACKUP_KIND[b.kind] ?? BACKUP_KIND.desconocida;
                  const sel = target?.path === b.path;
                  return (
                    <tr key={b.path} className="border-t border-line" style={{ background: sel ? "#1A2340" : undefined }}>
                      <td className="px-5 py-3">
                        <span className="flex flex-col">
                          <span className="font-semibold">{dateTime(b.createdAt)}</span>
                          <span className="text-xs text-sub">
                            {b.file}
                            {!b.broken && ` · ${num(b.cards)} cartas · ${num(b.photos)} fotos`}
                          </span>
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <span className="rounded-md bg-chip px-[9px] py-[3px] text-xs font-semibold whitespace-nowrap" style={{ color: k.color }}>
                          {k.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap">{bytes(b.size)}</td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <Integrity b={b} />
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {!b.broken && (
                          <button
                            type="button"
                            disabled={busy}
                            className="cursor-pointer border-0 bg-transparent px-2 font-semibold text-gold disabled:opacity-50"
                            onClick={() => startRestore(b.path, dateTime(b.createdAt))}
                          >
                            Restaurar
                          </button>
                        )}
                        <button type="button" disabled={busy} className="cursor-pointer border-0 bg-transparent px-2 text-sub hover:text-neg disabled:opacity-50" onClick={() => del(b)}>
                          Borrar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {d && (
            <div className="border-t border-line px-5 py-3 text-[13px] text-sub">
              Destino: {d.dir}
              {d.settings.auto ? ` · se conservan las ${d.settings.keep} últimas automáticas` : ""}
            </div>
          )}
        </section>

        <div className="flex min-w-[320px] flex-[2_1_340px] flex-col gap-4">
          {target && (
            <Panel className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <H2>Restaurar · {target.label}</H2>
                <button type="button" aria-label="Cerrar" className="cursor-pointer border-0 bg-transparent text-lg text-sub" onClick={() => setTarget(null)}>
                  ×
                </button>
              </div>
              <span className="text-[13px] text-sub">Los datos actuales no se sustituyen hasta superar todas las comprobaciones.</span>
              {!report && <span className="text-sub">{busy ? "Comprobando la copia…" : ""}</span>}
              {report?.checks.map((c) => (
                <div key={c.label} className="flex items-start gap-2.5 border-t border-line pt-2.5">
                  <span aria-hidden className={`mt-0.5 font-bold ${c.ok ? "text-pos" : "text-neg"}`}>
                    {c.ok ? "✓" : "✕"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{c.label}</span>
                    <span className="text-[13px] break-words text-sub">{c.detail}</span>
                  </span>
                </div>
              ))}
              {report && report.item && (
                <span className="text-[13px] text-sub">
                  Contiene {num(report.item.cards)} cartas, {num(report.item.copies)} ejemplares y {num(report.item.photos)} fotos · versión {report.item.appVersion}
                </span>
              )}
              {report?.ok && (
                <>
                  <label className="flex cursor-pointer items-center gap-3 border-t border-line pt-3">
                    <input type="checkbox" checked={keepCurrent} onChange={(e) => setKeepCurrent(e.target.checked)} className="size-[18px] accent-gold" />
                    <span>Guardar antes una copia de los datos actuales</span>
                  </label>
                  <div className="flex gap-2">
                    <Button variant="danger" disabled={busy} onClick={doRestore}>
                      Sustituir datos y restaurar
                    </Button>
                    <Button onClick={() => setTarget(null)}>Cancelar</Button>
                  </div>
                </>
              )}
              {report && !report.ok && <span className="font-medium text-neg">La copia no supera las comprobaciones: no se puede restaurar.</span>}
            </Panel>
          )}
          {d && <AutoPanel settings={d.settings} dir={d.dir} />}
        </div>
      </div>

      <section className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-4">
        <Panel className="flex flex-col gap-2.5">
          <H2>Exportación completa</H2>
          <span className="flex-1 text-sub">Un único archivo con base de datos, fotografías y configuración, listo para llevar a otro ordenador y restaurarlo allí.</span>
          <Button className="self-start" disabled={busy} onClick={exportFull}>
            Exportar colección…
          </Button>
        </Panel>
        <Panel className="flex flex-col gap-2.5">
          <H2>Exportar CSV / Excel</H2>
          <span className="flex-1 text-sub">Cartas, ejemplares, transacciones y wantlist en hojas separadas, sin fotografías.</span>
          <Button className="self-start" disabled={busy} onClick={exportData}>
            Exportar datos…
          </Button>
        </Panel>
        <Panel className="flex flex-col gap-2.5">
          <H2>Importar CSV / Excel</H2>
          <span className="flex-1 text-sub">Asistente con correspondencia de columnas, vista previa y detección de duplicados antes de guardar.</span>
          <Button className="self-start" disabled={busy} onClick={() => navigate("/importar")}>
            Importar datos…
          </Button>
        </Panel>
      </section>
    </>
  );
}
