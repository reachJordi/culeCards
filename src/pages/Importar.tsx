import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errorText } from "../api";
import { useDataVersion, useDebounced } from "../lib/hooks";
import { num } from "../lib/format";
import { Button, ErrorBanner, H2, PageHeader, Panel, Select } from "../components/ui";
import type { ImportPreview, ImportResult, ImportRowReport, ImportValidation } from "../types";

const STATUS: Record<ImportRowReport["status"], { label: string; color: string }> = {
  nueva: { label: "Nueva", color: "#4CCB8F" },
  existente: { label: "Ya existe", color: "#7FB0FF" },
  repetida: { label: "Repetida", color: "#F2C230" },
  error: { label: "Error", color: "#FF9C8A" },
};
type Filter = "todas" | ImportRowReport["status"];

export default function Importar() {
  const [path, setPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [validation, setValidation] = useState<ImportValidation | null>(null);
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update">("skip");
  const [backupFirst, setBackupFirst] = useState(true);
  const [filter, setFilter] = useState<Filter>("todas");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { bump } = useDataVersion();
  const dMapping = useDebounced(mapping, 300);
  const [params] = useSearchParams();

  const load = async (p: string, sheet: string | null) => {
    setBusy(true);
    setError(null);
    setValidation(null);
    try {
      const pv = await api.importPreview(p, sheet);
      setPath(p);
      setPreview(pv);
      setMapping(pv.mapping);
      setResult(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => {
    const f = await open({
      multiple: false,
      title: "Importar cartas",
      filters: [{ name: "Hojas de cálculo y CSV", extensions: ["xlsx", "xls", "xlsm", "ods", "csv", "txt"] }],
    });
    if (typeof f === "string") load(f, null);
  };

  // Abrir directamente un archivo indicado en la dirección (/importar?archivo=…).
  useEffect(() => {
    const f = params.get("archivo");
    if (f && !path) load(f, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // Validar al cargar y cada vez que cambia la correspondencia.
  useEffect(() => {
    if (!path || !preview) return;
    let alive = true;
    setChecking(true);
    api
      .importValidate(path, preview.sheet || null, dMapping)
      .then((v) => alive && (setValidation(v), setError(null)))
      .catch((e) => alive && (setValidation(null), setError(errorText(e))))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, [path, preview, dMapping]);

  const commit = async () => {
    if (!path || !preview) return;
    setBusy(true);
    setError(null);
    try {
      if (backupFirst) await api.backupCreate();
      const r = await api.importCommit(path, preview.sheet || null, mapping, onDuplicate);
      setResult(r);
      bump();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const setCol = (key: string, v: string) =>
    setMapping((m) => {
      const n = { ...m };
      if (v === "") delete n[key];
      else n[key] = Number(v);
      return n;
    });

  const v = validation;
  const toImport = v ? v.newCards + (onDuplicate === "update" ? v.existing : 0) : 0;
  const rows = (v?.rows ?? []).filter((r) => filter === "todas" || r.status === filter);

  if (result) {
    return (
      <>
        <PageHeader title="Importar cartas" subtitle={preview?.file} />
        <Panel className="flex flex-col gap-4">
          <H2>Importación terminada</H2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
            {[
              ["Cartas nuevas", result.created],
              ["Actualizadas", result.updated],
              ["Ejemplares añadidos", result.copies],
              ["Omitidas", result.skipped],
              ["Con errores (no importadas)", result.errors],
              ["Colecciones nuevas", result.collectionsCreated],
              ["Jugadores nuevos", result.playersCreated],
              ["Valoraciones", result.valuations],
            ].map(([l, n]) => (
              <div key={l as string} className="flex flex-col gap-1 rounded-xl border border-line bg-bg/40 px-4 py-3">
                <span className="text-xs font-semibold tracking-[0.06em] text-sub uppercase">{l}</span>
                <span className="font-display text-2xl font-bold">{num(n as number)}</span>
              </div>
            ))}
          </div>
          {result.purchases > 0 && <span className="text-sub">Se registraron {num(result.purchases)} compras con los costes del archivo (en Economía).</span>}
          {backupFirst && <span className="text-sub">Antes de importar se creó una copia de seguridad: si algo no te convence, puedes restaurarla en «Copias de seguridad».</span>}
          <div className="flex gap-2">
            <Link to="/biblioteca">
              <Button variant="primary">Ver la biblioteca</Button>
            </Link>
            <Button
              onClick={() => {
                setResult(null);
                setPreview(null);
                setPath(null);
                setValidation(null);
              }}
            >
              Importar otro archivo
            </Button>
          </div>
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Importar cartas" subtitle={preview ? `${preview.file} · ${num(preview.totalRows)} filas` : "Desde Excel, OpenDocument o CSV"}>
        <Link to="/copias" className="link font-medium">
          Volver a Copias
        </Link>
        <Button variant={preview ? "secondary" : "primary"} onClick={pick} disabled={busy}>
          {preview ? "Elegir otro archivo…" : "Elegir archivo…"}
        </Button>
      </PageHeader>
      <ErrorBanner error={error} />

      {!preview && (
        <Panel className="flex flex-col gap-3">
          <H2>Cómo funciona</H2>
          <ol className="m-0 flex flex-col gap-1.5 pl-5 text-soft">
            <li>Elige un archivo con una fila por carta y una fila de títulos (.xlsx, .xls, .ods o .csv).</li>
            <li>Indica qué columna corresponde a cada dato. Las que se llaman como los nuestros se reconocen solas.</li>
            <li>Revisa la vista previa: verás las cartas nuevas, las que ya tienes (misma colección, número y tipo) y los errores.</li>
            <li>Confirma: todo se guarda de una vez, y si algo falla no se guarda nada.</li>
          </ol>
          <span className="text-[13px] text-sub">
            Imprescindibles: <strong>Colección</strong> y <strong>Número</strong>. Opcionales: temporada, editorial, tipo (por defecto «Base»), jugador, título,
            notas, ejemplares (cuántos tienes), estado, ubicación, coste por ejemplar, valor actual y tus características personalizadas. Las colecciones,
            editoriales y jugadores que no existan se crean.
          </span>
        </Panel>
      )}

      {preview && (
        <div className="flex flex-wrap items-start gap-4">
          <Panel className="flex min-w-[360px] flex-[1_1_380px] flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <H2>Columnas</H2>
              {preview.sheets.length > 1 && (
                <label className="flex items-center gap-2 text-sub">
                  Hoja
                  <Select value={preview.sheet} onChange={(e) => path && load(path, e.target.value)} className="min-h-9 w-auto">
                    {preview.sheets.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </Select>
                </label>
              )}
            </div>
            {preview.targets.map((t) => {
              const col = mapping[t.key];
              const examples = col != null ? preview.sample.map((r) => r[col]).filter(Boolean).slice(0, 3).join(" · ") : "";
              return (
                <div key={t.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 border-t border-line pt-2.5">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">
                      {t.label}
                      {t.required && <span className="text-neg"> *</span>}
                    </span>
                    <span className="truncate text-xs text-sub" title={examples}>
                      {examples || (t.required ? "Obligatoria" : " ")}
                    </span>
                  </span>
                  <Select aria-label={`Columna para ${t.label}`} value={col ?? ""} onChange={(e) => setCol(t.key, e.target.value)} className="min-h-9">
                    <option value="">— No importar —</option>
                    {preview.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </Panel>

          <div className="flex min-w-0 flex-[2_1_560px] flex-col gap-4">
            <Panel className="flex flex-col gap-3">
              <H2>Vista previa</H2>
              {checking && !v && <span className="text-sub">Comprobando…</span>}
              {v && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ["todas", `Todas · ${num(v.total)}`],
                        ["nueva", `Nuevas · ${num(v.newCards)}`],
                        ["existente", `Ya existen · ${num(v.existing)}`],
                        ["repetida", `Repetidas · ${num(v.repeated)}`],
                        ["error", `Con errores · ${num(v.errors)}`],
                      ] as [Filter, string][]
                    ).map(([k, l]) => (
                      <button
                        key={k}
                        type="button"
                        aria-pressed={filter === k}
                        onClick={() => setFilter(k)}
                        className={`min-h-9 cursor-pointer rounded-lg border px-3 text-[13px] font-semibold ${filter === k ? "border-garnet bg-garnet text-white" : "border-line2 bg-transparent text-soft"}`}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                  {v.newCollections.length > 0 && (
                    <span className="text-[13px] text-sub">
                      Colecciones nuevas: <span className="text-ink">{v.newCollections.slice(0, 6).join(", ")}</span>
                      {v.newCollections.length > 6 ? ` y ${v.newCollections.length - 6} más` : ""}
                    </span>
                  )}
                  <div className="max-h-[420px] overflow-auto rounded-xl border border-line">
                    <table className="w-full border-collapse text-left text-[13px]">
                      <thead className="sticky top-0 bg-panel">
                        <tr className="text-xs text-sub">
                          <th className="px-3 py-2 font-semibold">Fila</th>
                          <th className="px-3 py-2 font-semibold">Estado</th>
                          <th className="px-3 py-2 font-semibold">Carta</th>
                          <th className="px-3 py-2 text-right font-semibold">Ejempl.</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.length === 0 && (
                          <tr className="border-t border-line">
                            <td colSpan={4} className="px-3 py-4 text-sub">
                              Ninguna fila en este grupo.
                            </td>
                          </tr>
                        )}
                        {rows.map((r) => (
                          <tr key={r.line} className="border-t border-line align-top">
                            <td className="px-3 py-2 text-sub">{r.line}</td>
                            <td className="px-3 py-2 font-semibold whitespace-nowrap" style={{ color: STATUS[r.status].color }}>
                              {STATUS[r.status].label}
                            </td>
                            <td className="px-3 py-2">
                              {r.label && (
                                <span className="block">
                                  {r.name && <strong>{r.name} · </strong>}
                                  {r.label}
                                </span>
                              )}
                              {r.messages.map((m) => (
                                <span key={m} className="block text-xs" style={{ color: r.status === "error" ? "#FF9C8A" : "#AEB8D0" }}>
                                  {m}
                                </span>
                              ))}
                            </td>
                            <td className="px-3 py-2 text-right">{r.copies ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {v.rows.length < v.total && <span className="text-xs text-sub">Se muestran las primeras {num(v.rows.length)} filas.</span>}
                </>
              )}
            </Panel>

            {v && (
              <Panel className="flex flex-col gap-3">
                <H2>Importar</H2>
                <label className="flex cursor-pointer items-start gap-3">
                  <input type="radio" name="dup" checked={onDuplicate === "skip"} onChange={() => setOnDuplicate("skip")} className="mt-1 size-4 accent-gold" />
                  <span>
                    Omitir las cartas que ya existen
                    <span className="block text-[13px] text-sub">Solo se añaden las nuevas.</span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3">
                  <input type="radio" name="dup" checked={onDuplicate === "update"} onChange={() => setOnDuplicate("update")} className="mt-1 size-4 accent-gold" />
                  <span>
                    Actualizar las que ya existen
                    <span className="block text-[13px] text-sub">
                      Se rellenan los datos que traiga el archivo. «Ejemplares» indica cuántos tienes: solo se añaden los que falten, nunca se quitan.
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-3 border-t border-line pt-3">
                  <input type="checkbox" checked={backupFirst} onChange={(e) => setBackupFirst(e.target.checked)} className="size-[18px] accent-gold" />
                  <span>Crear antes una copia de seguridad</span>
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="primary" disabled={busy || checking || toImport === 0} onClick={commit}>
                    {busy ? "Importando…" : `Importar ${num(toImport)} ${toImport === 1 ? "carta" : "cartas"}`}
                  </Button>
                  {v.errors > 0 && <span className="text-[13px] text-neg">{num(v.errors)} filas con errores no se importarán.</span>}
                </div>
              </Panel>
            )}
          </div>
        </div>
      )}
    </>
  );
}
