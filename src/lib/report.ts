import { fold } from "./format";
import type { Collection } from "../types";

/** Cartas de la colección: su tamaño oficial, o las creadas en la app si no se conoce o son más. */
export const collectionTarget = (c: Collection) => Math.max(c.totalCards ?? 0, c.catalogCards);

/** Nombre con la temporada, sin repetirla si ya forma parte de él. */
export const collectionName = (c: { name: string; season: string | null }) =>
  c.season && !c.name.includes(c.season) ? `${c.name} ${c.season}` : c.name;

/** Progreso de una colección sobre su tamaño (ver collectionTarget). */
export interface CollectionProgress extends Collection {
  target: number;
  have: number;
  missing: number;
  /** Cartas que faltan y ya están creadas en la app (las demás aún no se han dado de alta). */
  missingInCatalog: number;
  p: number;
}

export interface SeasonProgress {
  /** Cadena vacía = sin temporada. */
  season: string;
  collections: number;
  done: number;
  catalog: number;
  target: number;
  have: number;
  missing: number;
  missingInCatalog: number;
  p: number;
}

/** Porcentaje que solo llega a 100 cuando no falta nada. */
const percent = (have: number, target: number) =>
  target === 0 ? 0 : have >= target ? 100 : Math.min(99, Math.round((have / target) * 100));

export function collectionProgress(c: Collection): CollectionProgress {
  const target = collectionTarget(c);
  const have = Math.min(c.owned, target);
  const missing = target - have;
  return { ...c, target, have, missing, missingInCatalog: Math.min(missing, c.catalogCards - c.owned), p: percent(have, target) };
}

export function buildReport(collections: Collection[]) {
  // Sin tamaño ni cartas no hay nada que medir.
  const all = collections.map(collectionProgress).filter((c) => c.target > 0);
  const total = { season: "", collections: 0, done: 0, catalog: 0, target: 0, have: 0, missing: 0, missingInCatalog: 0, p: 0 };
  const bySeason = new Map<string, SeasonProgress>();
  for (const c of all) {
    const key = c.season ?? "";
    let s = bySeason.get(key);
    if (!s) bySeason.set(key, (s = { ...total, season: key }));
  }
  const add = (s: SeasonProgress, c: CollectionProgress) => {
    s.collections += 1;
    s.done += c.missing === 0 ? 1 : 0;
    s.catalog += c.catalogCards;
    s.target += c.target;
    s.have += c.have;
    s.missing += c.missing;
    s.missingInCatalog += c.missingInCatalog;
    s.p = percent(s.have, s.target);
  };
  for (const c of all) {
    add(bySeason.get(c.season ?? "")!, c);
    add(total, c);
  }
  const seasons = [...bySeason.values()].sort((a, b) => (a.season < b.season ? 1 : a.season > b.season ? -1 : 0));
  // Primero las empezadas a las que menos les falta.
  const pending = all
    .filter((c) => c.missing > 0)
    .sort((a, b) => Number(a.have === 0) - Number(b.have === 0) || a.missing - b.missing || b.p - a.p || (fold(a.name) < fold(b.name) ? -1 : 1));
  return { total: total as SeasonProgress, seasons, pending, started: pending.filter((c) => c.have > 0) };
}

export const seasonLabel = (s: string) => s || "Sin temporada";

/** Dónde ver lo que falta de una temporada: sus cartas sin conseguir o, si no hay ninguna creada, sus colecciones. */
export function seasonLink(s: SeasonProgress): string {
  const q = encodeURIComponent(s.season);
  if (s.missingInCatalog > 0) return `/biblioteca?estado=falta&temporada=${q}`;
  if (s.catalog > 0 || !s.season) return `/biblioteca?temporada=${q}`;
  return `/colecciones?temporada=${q}`;
}

export const collectionLink = (c: CollectionProgress) =>
  `/biblioteca?${c.missingInCatalog > 0 ? "estado=falta&" : ""}coleccion=${c.id}`;
