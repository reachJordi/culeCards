export interface AppInfo {
  version: string;
  schemaVersion: number;
  expectedSchemaVersion: number;
  dataDir: string;
  portable: boolean;
  dbBytes: number;
}

export interface SidebarCounts {
  cards: number;
  collections: number;
  duplicates: number;
  wantlist: number;
  players: number;
  publishers: number;
}

export interface DashboardSummary {
  catalogCards: number;
  ownedCards: number;
  copies: number;
  duplicateCopies: number;
  cardsThisMonth: number;
  collections: number;
  collectionsDone: number;
}

export interface RecentCard {
  id: number;
  number: string;
  name: string;
  cardType: string;
  collection: string;
  publisher: string;
  copies: number;
  cover: string | null;
}

export interface ActivityItem {
  id: number;
  entity: string;
  entityId: number | null;
  action: string;
  text: string;
  amountCents: number | null;
  at: string;
}

export interface Publisher {
  id: number;
  name: string;
  country: string | null;
  notes: string | null;
  collections: number;
  cards: number;
  owned: number;
  target: number;
}

export interface Collection {
  id: number;
  publisherId: number;
  publisher: string;
  name: string;
  season: string | null;
  totalCards: number | null;
  notes: string | null;
  catalogCards: number;
  owned: number;
  duplicates: number;
  cover: string | null;
  seriesId: number | null;
  series: string | null;
}

/** Carta del catálogo sin ningún ejemplar en tu poder. */
export interface MissingCard {
  collectionId: number;
  number: string;
  name: string;
  cardType: string;
}

export interface Series {
  id: number;
  name: string;
  collections: number;
}

export interface Player {
  id: number;
  name: string;
  position: string | null;
  firstYear: number | null;
  lastYear: number | null;
  notes: string | null;
  cards: number;
  owned: number;
}

export interface PlayerCursor {
  k: string;
  id: number;
}
export interface PlayerPage {
  items: Player[];
  nextCursor: PlayerCursor | null;
}

export interface PlayerCard {
  id: number;
  number: string;
  cardType: string;
  collection: string;
  season: string | null;
  copies: number;
  cover: string | null;
}
export interface PlayerDetail {
  player: Player;
  cards: PlayerCard[];
}

export type Status = "todas" | "tengo" | "rep" | "falta";
export type SortKey = "recientes" | "numero" | "jugador";

export type QuickStatus = "nueva" | "existente" | "repetida" | "error";
export interface QuickRow {
  status: QuickStatus;
  text: string;
  number: string;
  name: string;
  cardType: string;
  newPlayer: boolean;
  message: string | null;
}

/** Resultado de marcar cartas como conseguidas. */
export interface Obtained {
  copyIds: number[];
  wants: unknown[];
}

export interface CardFilters {
  status?: Status;
  query?: string;
  /** Cadena vacía = sin temporada. */
  seasons?: string[];
  collectionIds?: number[];
  publisherIds?: number[];
  cardTypes?: string[];
  conditions?: string[];
  playerId?: number;
}

export interface CardListItem {
  id: number;
  number: string;
  name: string;
  hasPlayer: boolean;
  cardType: string;
  collection: string;
  season: string | null;
  publisher: string;
  copies: number;
  cover: string | null;
  wanted: boolean;
}

export interface CardCursor {
  k: string | number | null;
  id: number;
}
export interface CardPage {
  items: CardListItem[];
  nextCursor: CardCursor | null;
}

export interface Facet {
  key: string;
  label: string;
  n: number;
}
export interface Facets {
  status: Record<Status, number>;
  seasons: Facet[];
  collections: Facet[];
  publishers: Facet[];
  types: Facet[];
  conditions: Facet[];
}

export type Condition = "Perfecta" | "Buena" | "Con defectos";
export type Destination = "coleccion" | "venta" | "cambio" | "reservada";

export interface CopyRow {
  id: number;
  condition: Condition;
  location: string | null;
  destination: Destination;
  askingPriceCents: number | null;
  acquiredAt: string | null;
  disposedAt: string | null;
  notes: string | null;
  createdAt: string;
  photos: number;
  costCents: number | null;
  acquiredVia: TxKind | null;
  soldCents: number | null;
  disposedVia: TxKind | null;
}

export interface CardDetail {
  id: number;
  number: string;
  title: string | null;
  cardType: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  collectionId: number;
  collection: string;
  season: string | null;
  totalCards: number | null;
  publisherId: number;
  publisher: string;
  playerId: number | null;
  player: string | null;
  position: string | null;
  coverPhotoId: number | null;
  valueCents: number | null;
  valuations: Valuation[];
  custom: CustomValue[];
  wanted: WantEntry | null;
  photos: Photo[];
  copies: CopyRow[];
  history: ActivityItem[];
}

export interface CardInput {
  id?: number;
  collectionId: number;
  playerName?: string | null;
  number: string;
  title?: string | null;
  cardType?: string | null;
  notes?: string | null;
  firstCopy?: {
    condition?: Condition;
    location?: string | null;
    acquiredAt?: string | null;
    costCents?: number | null;
    counterparty?: string | null;
  } | null;
}

export interface CopyInput {
  id?: number;
  cardId: number;
  condition: Condition;
  location?: string | null;
  destination?: Destination;
  askingPriceCents?: number | null;
  acquiredAt?: string | null;
  notes?: string | null;
  costCents?: number | null;
  counterparty?: string | null;
}

export type PhotoRole = "anverso" | "reverso" | "detalle";
export interface Photo {
  linkId: number;
  photoId: number;
  sha256: string;
  ext: string;
  role: PhotoRole;
  position: number;
  width: number;
  height: number;
  bytes: number;
}
export interface PhotoTarget {
  kind: "card" | "copy";
  id: number;
}
export interface PhotoAddResult {
  linkId: number;
  photoId: number;
  reused: boolean;
  alreadyLinked: boolean;
}
export interface PhotoSettings {
  maxSide: number;
  quality: number;
}
export interface StorageUsage {
  photos: number;
  photoBytes: number;
  thumbBytes: number;
  dbBytes: number;
}

export interface DuplicatesSummary {
  copies: number;
  cards: number;
  forSale: number;
  forSaleCents: number;
  forTrade: number;
  reserved: number;
  unassigned: number;
  valueCents: number;
}
export interface NameCursor {
  k: string;
  id: number;
}
export interface DuplicateRow {
  cardId: number;
  number: string;
  name: string;
  cardType: string;
  collection: string;
  season: string | null;
  cover: string | null;
  qty: number;
  copyIds: number[];
  conditions: string[];
  destinations: Destination[];
  askingCents: number | null;
  askingMixed: boolean;
}
export interface DuplicatePage {
  items: DuplicateRow[];
  nextCursor: NameCursor | null;
  total: number;
}
export type Priority = 1 | 2 | 3;
export interface WantEntry {
  cardId: number;
  priority: Priority;
  maxPriceCents: number | null;
  lastSeenCents: number | null;
  notes: string | null;
  addedAt?: string | null;
}
export interface WantItem extends WantEntry {
  number: string;
  name: string;
  cardType: string;
  collection: string;
  season: string | null;
  cover: string | null;
  owned: number;
}
export interface WantCounts {
  todas: number;
  alta: number;
  media: number;
  baja: number;
  budgetCents: number;
}

// ======================= Economía =======================
export type TxKind = "compra" | "venta" | "cambio";
export type Period = "12m" | "year" | "all";
export interface Valuation {
  id: number;
  valueCents: number;
  source: string;
  valuedAt: string;
}
export interface TxRow {
  id: number;
  kind: TxKind;
  occurredAt: string;
  counterparty: string | null;
  concept: string | null;
  amountCents: number;
  notes: string | null;
  copiesIn: number;
  copiesOut: number;
}
export interface TxCursor {
  k: string;
  id: number;
}
export interface TxPage {
  items: TxRow[];
  nextCursor: TxCursor | null;
  total: number;
}
export interface TxItem {
  id: number;
  direction: "in" | "out";
  amountCents: number | null;
  copyId: number | null;
  cardId: number | null;
  name: string | null;
  number: string | null;
  cardType: string | null;
  collection: string | null;
  condition: Condition | null;
}
export interface TxDetail extends TxRow {
  items: TxItem[];
}
export interface TxIncoming {
  cardId: number;
  condition?: Condition;
  location?: string | null;
  costCents?: number | null;
}
export interface TxInput {
  id?: number;
  kind: TxKind;
  occurredAt: string;
  counterparty?: string | null;
  concept?: string | null;
  amountCents: number;
  notes?: string | null;
  outCopyIds?: number[];
  incoming?: TxIncoming[];
}
export interface EconomySummary {
  investedCents: number;
  soldCents: number;
  investedPeriodCents: number;
  soldPeriodCents: number;
  transactionsPeriod: number;
  valueCents: number;
  valuedCards: number;
  ownedCards: number;
  balanceCents: number;
}
export interface MonthFlow {
  month: string;
  buyCents: number;
  sellCents: number;
  count: number;
}
export interface TopCard {
  cardId: number;
  name: string;
  number: string;
  cardType: string;
  collection: string;
  cover: string | null;
  valueCents: number;
  copies: number;
  costCents: number | null;
}
export interface ValuePoint {
  month: string;
  valueCents: number;
  cards: number;
  copies: number;
  live: boolean;
}

// ======================= Copias de seguridad =======================
export type BackupKind = "manual" | "automatica" | "antes_actualizar" | "antes_restaurar" | "exportacion" | "desconocida";
export interface BackupItem {
  file: string;
  path: string;
  kind: BackupKind;
  createdAt: string;
  size: number;
  appVersion: string;
  schemaVersion: number;
  cards: number;
  copies: number;
  photos: number;
  verifiedAt: string | null;
  verifiedOk: boolean | null;
  broken: boolean;
}
export interface BackupSettings {
  dir: string;
  auto: boolean;
  frequency: "daily" | "weekly";
  keep: number;
  beforeUpdate: boolean;
}
export interface BackupList {
  dir: string;
  items: BackupItem[];
  totalBytes: number;
  freeBytes: number | null;
  dataBytes: number;
  nextAuto: string | null;
  settings: BackupSettings;
}
export interface BackupCheck {
  label: string;
  ok: boolean;
  detail: string;
}
export interface VerifyReport {
  ok: boolean;
  checks: BackupCheck[];
  item: BackupItem | null;
  neededBytes: number;
  freeBytes: number | null;
}
export interface BackupProgress {
  op: "create" | "restore" | "verify";
  phase: string;
  done: number;
  total: number;
  kind: BackupKind | null;
}

// ======================= Características personalizadas =======================
export type FieldScope = "card" | "copy";
export type FieldType = "text" | "number" | "boolean" | "option";
export interface CustomField {
  id: number;
  name: string;
  scope: FieldScope;
  fieldType: FieldType;
  options: string[];
  position: number;
  uses: number;
}
export interface CustomValue {
  fieldId: number;
  entityId: number;
  value: string;
}

// ======================= Importar / exportar =======================
export interface ImportTarget {
  key: string;
  label: string;
  required: boolean;
}
export interface ImportPreview {
  file: string;
  sheets: string[];
  sheet: string;
  headers: string[];
  sample: string[][];
  totalRows: number;
  mapping: Record<string, number>;
  targets: ImportTarget[];
}
export interface ImportRowReport {
  line: number;
  status: "nueva" | "existente" | "repetida" | "error";
  label: string;
  name: string;
  copies: number | null;
  messages: string[];
}
export interface ImportValidation {
  total: number;
  newCards: number;
  existing: number;
  repeated: number;
  errors: number;
  copies: number;
  newCollections: string[];
  rows: ImportRowReport[];
}
export interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  copies: number;
  collectionsCreated: number;
  playersCreated: number;
  valuations: number;
  purchases: number;
}
export interface ExportResult {
  files: string[];
  cards: number;
  copies: number;
  transactions: number;
  wantlist: number;
}
