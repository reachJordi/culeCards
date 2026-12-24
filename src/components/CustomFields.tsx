import { useState } from "react";
import type { FormEvent } from "react";
import { api, errorText } from "../api";
import { useAsync, useDataVersion } from "../lib/hooks";
import { Button, ErrorBanner, Field, H2, Modal, Panel, Select, TextArea, TextInput, useConfirm, useToast } from "./ui";
import type { CustomField, CustomValue, FieldScope, FieldType } from "../types";

export const TYPE_LABEL: Record<FieldType, string> = { text: "Texto", number: "Número", boolean: "Sí / No", option: "Lista de opciones" };
export const SCOPE_LABEL: Record<FieldScope, string> = { card: "Carta", copy: "Ejemplar" };

/** Valor guardado → texto legible. */
export function displayValue(f: CustomField, v: string): string {
  if (f.fieldType === "boolean") return v === "true" ? "Sí" : "No";
  if (f.fieldType === "number") return v.replace(".", ",");
  return v;
}

/** Valor guardado → valor del control de edición. */
const toInput = (f: CustomField, v: string | undefined) => (v == null ? "" : f.fieldType === "number" ? v.replace(".", ",") : v);

/** Control de edición según el tipo del campo. */
export function CustomInput({ field, value, onChange }: { field: CustomField; value: string; onChange: (v: string) => void }) {
  if (field.fieldType === "boolean")
    return (
      <Select aria-label={field.name} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        <option value="true">Sí</option>
        <option value="false">No</option>
      </Select>
    );
  if (field.fieldType === "option")
    return (
      <Select aria-label={field.name} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {field.options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </Select>
    );
  return (
    <TextInput
      aria-label={field.name}
      inputMode={field.fieldType === "number" ? "decimal" : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.fieldType === "number" ? "0" : ""}
    />
  );
}

/** Estado de edición de los valores de un ámbito para una entidad. */
export function useCustomDraft(fields: CustomField[], values: CustomValue[], entityId: number | undefined) {
  const initial = () =>
    Object.fromEntries(fields.map((f) => [f.id, toInput(f, values.find((v) => v.fieldId === f.id && v.entityId === entityId)?.value)]));
  const [draft, setDraft] = useState<Record<number, string>>(initial);
  const [seeded, setSeeded] = useState(fields.length);
  if (seeded !== fields.length) {
    // Los campos llegan de forma asíncrona: rellenar al recibirlos.
    setSeeded(fields.length);
    setDraft(initial());
  }
  const payload = () => fields.map((f) => ({ fieldId: f.id, value: (draft[f.id] ?? "").trim() || null }));
  return { draft, set: (id: number, v: string) => setDraft((d) => ({ ...d, [id]: v })), payload };
}

/** Editar las características de una carta. */
export function CustomValuesModal({
  fields,
  values,
  cardId,
  onClose,
}: {
  fields: CustomField[];
  values: CustomValue[];
  cardId: number;
  onClose: () => void;
}) {
  const { draft, set, payload } = useCustomDraft(fields, values, cardId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { bump } = useDataVersion();
  const toast = useToast();
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    try {
      await api.customValuesSet("card", cardId, payload());
      bump();
      toast("Características guardadas");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Características de la carta"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        {fields.map((f) => (
          <Field key={f.id} label={f.name} hint={TYPE_LABEL[f.fieldType]}>
            <CustomInput field={f} value={draft[f.id] ?? ""} onChange={(v) => set(f.id, v)} />
          </Field>
        ))}
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

function FieldFormModal({ field, onClose }: { field?: CustomField; onClose: () => void }) {
  const [name, setName] = useState(field?.name ?? "");
  const [scope, setScope] = useState<FieldScope>(field?.scope ?? "card");
  const [fieldType, setFieldType] = useState<FieldType>(field?.fieldType ?? "text");
  const [options, setOptions] = useState((field?.options ?? []).join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { bump } = useDataVersion();
  const toast = useToast();
  const confirm = useConfirm();
  const locked = (field?.uses ?? 0) > 0;
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      bump();
      toast(msg);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    run(
      () => api.customFieldSave({ id: field?.id, name, scope, fieldType, options: options.split("\n") }),
      field ? "Campo actualizado" : "Campo creado",
    );
  };
  const remove = async () => {
    const ok = await confirm({
      title: "Eliminar campo",
      message: `Se eliminará «${field!.name}»${field!.uses ? ` y sus ${field!.uses} valores guardados` : ""}. No se puede deshacer.`,
      confirm: "Eliminar",
      danger: true,
    });
    if (ok) run(() => api.customFieldDelete(field!.id), "Campo eliminado");
  };
  return (
    <Modal
      title={field ? "Editar campo" : "Nuevo campo"}
      onClose={onClose}
      width={480}
      footer={
        <>
          {field && (
            <Button variant="danger" className="mr-auto" disabled={busy} onClick={remove}>
              Eliminar
            </Button>
          )}
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={busy} onClick={() => submit()}>
            Guardar
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label="Nombre">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Acabado, Numerada, Firmada…" required />
          </Field>
        </div>
        <Field label="Se aplica a" hint={locked ? "Tiene valores: no se puede cambiar" : undefined}>
          <Select value={scope} disabled={locked} onChange={(e) => setScope(e.target.value as FieldScope)}>
            <option value="card">Carta (catálogo)</option>
            <option value="copy">Cada ejemplar</option>
          </Select>
        </Field>
        <Field label="Tipo">
          <Select value={fieldType} disabled={locked} onChange={(e) => setFieldType(e.target.value as FieldType)}>
            {(Object.keys(TYPE_LABEL) as FieldType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        {fieldType === "option" && (
          <div className="col-span-2">
            <Field label="Opciones" hint="Una por línea">
              <TextArea rows={4} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={"Holográfico\nMate\nBrillante"} />
            </Field>
          </div>
        )}
        <button type="submit" hidden />
      </form>
      <ErrorBanner error={error} />
    </Modal>
  );
}

/** Gestión de campos en Configuración. */
export function CustomFieldsPanel() {
  const { data: fields, error } = useAsync(() => api.customFieldsList(), []);
  const [editing, setEditing] = useState<{ field?: CustomField } | null>(null);
  const { bump } = useDataVersion();
  const toast = useToast();
  const move = async (scope: FieldScope, id: number, dir: -1 | 1) => {
    const list = (fields ?? []).filter((f) => f.scope === scope).map((f) => f.id);
    const i = list.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    try {
      await api.customFieldsReorder(list);
      bump();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  return (
    <Panel className="flex flex-col gap-3" >
      <div id="campos" className="flex items-center justify-between gap-2">
        <H2>Características personalizadas</H2>
        <Button className="min-h-9 px-3 text-[13px]" onClick={() => setEditing({})}>
          + Nuevo campo
        </Button>
      </div>
      <ErrorBanner error={error} />
      {fields && fields.length === 0 && (
        <span className="text-sub">Añade los datos que quieras guardar de tus cartas o de cada ejemplar: acabado, numerada, firmada, nota de gradación…</span>
      )}
      {(["card", "copy"] as FieldScope[]).map((scope) => {
        const list = (fields ?? []).filter((f) => f.scope === scope);
        if (list.length === 0) return null;
        return (
          <div key={scope} className="flex flex-col">
            <span className="pb-1 text-xs font-semibold tracking-[0.06em] text-sub uppercase">{scope === "card" ? "De la carta" : "De cada ejemplar"}</span>
            {list.map((f, i) => (
              <div key={f.id} className="flex items-center gap-3 border-t border-line py-2.5">
                <span className="min-w-0 flex-1 font-medium">{f.name}</span>
                <span className="w-36 text-sub">{TYPE_LABEL[f.fieldType]}</span>
                <span className="w-28 text-[13px] text-sub">{f.uses ? `${f.uses} ${f.uses === 1 ? "valor" : "valores"}` : "Sin usar"}</span>
                <button type="button" aria-label="Subir" disabled={i === 0} className="cursor-pointer border-0 bg-transparent px-1 text-sub disabled:opacity-30" onClick={() => move(scope, f.id, -1)}>
                  ↑
                </button>
                <button
                  type="button"
                  aria-label="Bajar"
                  disabled={i === list.length - 1}
                  className="cursor-pointer border-0 bg-transparent px-1 text-sub disabled:opacity-30"
                  onClick={() => move(scope, f.id, 1)}
                >
                  ↓
                </button>
                <button type="button" className="cursor-pointer border-0 bg-transparent px-2 text-gold" onClick={() => setEditing({ field: f })}>
                  Editar
                </button>
              </div>
            ))}
          </div>
        );
      })}
      {editing && <FieldFormModal field={editing.field} onClose={() => setEditing(null)} />}
    </Panel>
  );
}
