import { invoke } from "@tauri-apps/api/core";
import type * as T from "../types";

const call = <R>(cmd: string, args?: Record<string, unknown>) => invoke<R>(cmd, args);

export const api = {
  appInfo: () => call<T.AppInfo>("app_info"),
  sidebarCounts: () => call<T.SidebarCounts>("sidebar_counts"),
  dashboardSummary: () => call<T.DashboardSummary>("dashboard_summary"),
  recentCards: (limit = 6) => call<T.RecentCard[]>("recent_cards", { limit }),
  recentActivity: (limit = 6) => call<T.ActivityItem[]>("recent_activity", { limit }),

  publishersList: () => call<T.Publisher[]>("publishers_list"),
  publisherSave: (input: { id?: number; name: string; country?: string | null; notes?: string | null }) =>
    call<number>("publisher_save", { input }),
  publisherDelete: (id: number) => call<void>("publisher_delete", { id }),

  collectionsList: (season?: string | null) => call<T.Collection[]>("collections_list", { season: season ?? null }),
  reportMissingCards: () => call<T.MissingCard[]>("report_missing_cards"),
  collectionSeasons: () => call<string[]>("collection_seasons"),
  collectionSave: (input: {
    id?: number;
    publisherId: number;
    name: string;
    season?: string | null;
    totalCards?: number | null;
    notes?: string | null;
    seriesId?: number | null;
  }) => call<number>("collection_save", { input }),
  seriesList: () => call<T.Series[]>("series_list"),
  seriesSave: (input: { id?: number; name: string }) => call<number>("series_save", { input }),
  seriesDelete: (id: number) => call<number>("series_delete", { id }),
  collectionDelete: (id: number) => call<void>("collection_delete", { id }),

  playersList: (query: string | null, cursor: T.PlayerCursor | null, limit = 25) =>
    call<T.PlayerPage>("players_list", { query, cursor, limit }),
  playersCount: (query: string | null) => call<number>("players_count", { query }),
  playerGet: (id: number) => call<T.PlayerDetail>("player_get", { id }),
  playerSave: (input: {
    id?: number;
    name: string;
    position?: string | null;
    firstYear?: number | null;
    lastYear?: number | null;
    notes?: string | null;
  }) => call<number>("player_save", { input }),
  playerDelete: (id: number) => call<void>("player_delete", { id }),
  cardTypes: () => call<string[]>("card_types"),

  cardsList: (filters: T.CardFilters, sort: T.SortKey, cursor: T.CardCursor | null, limit = 60) =>
    call<T.CardPage>("cards_list", { filters, sort, cursor, limit }),
  cardsCount: (filters: T.CardFilters) => call<number>("cards_count", { filters }),
  cardsFacets: (filters: T.CardFilters) => call<T.Facets>("cards_facets", { filters }),
  cardGet: (id: number) => call<T.CardDetail>("card_get", { id }),
  cardSave: (input: T.CardInput) => call<number>("card_save", { input }),
  quickAddPreview: (collectionId: number, text: string, cardType: string) =>
    call<T.QuickRow[]>("quick_add_preview", { collectionId, text, cardType }),
  quickAddCommit: (input: { collectionId: number; text: string; cardType: string; owned: boolean; acquiredAt: string | null }) =>
    call<number>("quick_add_commit", { input }),
  /** Añade un ejemplar a las cartas que no tienes; lo devuelto sirve para deshacerlo. */
  cardsObtain: (input: { cardIds: number[]; condition: T.Condition; location: string | null; acquiredAt: string | null }) =>
    call<T.Obtained>("cards_obtain", { input }),
  cardsObtainUndo: (done: T.Obtained) => call<void>("cards_obtain_undo", { done }),
  cardDelete: (id: number) => call<void>("card_delete", { id }),
  copySave: (input: T.CopyInput) => call<number>("copy_save", { input }),
  copyDispose: (id: number, reason?: string | null) => call<void>("copy_dispose", { id, reason: reason ?? null }),
  copyDelete: (id: number) => call<void>("copy_delete", { id }),

  photosList: (target: T.PhotoTarget) => call<T.Photo[]>("photos_list", { target }),
  photoAdd: (target: T.PhotoTarget, path: string, role: T.PhotoRole) =>
    call<T.PhotoAddResult>("photo_add", { target, path, role }),
  photoRemove: (linkId: number) => call<void>("photo_remove", { linkId }),
  photoSetRole: (linkId: number, role: T.PhotoRole) => call<void>("photo_set_role", { linkId, role }),
  cardSetCover: (cardId: number, photoId: number) => call<void>("card_set_cover", { cardId, photoId }),
  collectionSetCover: (collectionId: number, path: string) => call<string>("collection_set_cover", { collectionId, path }),
  collectionRemoveCover: (collectionId: number) => call<void>("collection_remove_cover", { collectionId }),
  settingsGet: () => call<T.PhotoSettings>("settings_get"),
  settingsSet: (input: T.PhotoSettings) => call<void>("settings_set", { input }),
  storageUsage: () => call<T.StorageUsage>("storage_usage"),
  thumbsRebuild: () => call<{ rebuilt: number; failed: string[] }>("thumbs_rebuild"),
  dbCompact: () => call<void>("db_compact"),

  duplicatesSummary: (collectionId: number | null) => call<T.DuplicatesSummary>("duplicates_summary", { collectionId }),
  duplicatesList: (collectionId: number | null, cursor: T.NameCursor | null, limit = 50) =>
    call<T.DuplicatePage>("duplicates_list", { collectionId, cursor, limit }),
  copiesSetDestination: (ids: number[], destination: T.Destination) => call<number>("copies_set_destination", { ids, destination }),
  copiesSetPrice: (ids: number[], cents: number | null) => call<number>("copies_set_price", { ids, cents }),
  copiesDisposeBulk: (ids: number[], reason: string | null) => call<number>("copies_dispose_bulk", { ids, reason }),
  duplicatesExportCsv: (path: string, collectionId: number | null) => call<number>("duplicates_export_csv", { path, collectionId }),
  wantlistList: (priority: T.Priority | null) => call<T.WantItem[]>("wantlist_list", { priority }),
  wantlistCounts: () => call<T.WantCounts>("wantlist_counts"),
  wantlistSave: (input: T.WantEntry) => call<void>("wantlist_save", { input }),
  wantlistRemove: (cardId: number) => call<void>("wantlist_remove", { cardId }),
  wantlistExportCsv: (path: string) => call<number>("wantlist_export_csv", { path }),

  transactionSave: (input: T.TxInput) => call<number>("transaction_save", { input }),
  transactionDelete: (id: number, undo: boolean) => call<void>("transaction_delete", { id, undo }),
  transactionGet: (id: number) => call<T.TxDetail>("transaction_get", { id }),
  transactionsList: (kind: T.TxKind | null, period: T.Period, cursor: T.TxCursor | null, limit = 50) =>
    call<T.TxPage>("transactions_list", { kind, period, cursor, limit }),
  transactionCounterparties: () => call<string[]>("transaction_counterparties"),
  transactionsExportCsv: (path: string, period: T.Period, kind: T.TxKind | null) =>
    call<number>("transactions_export_csv", { path, period, kind }),
  economySummary: (period: T.Period) => call<T.EconomySummary>("economy_summary", { period }),
  economyMonthly: (period: T.Period) => call<T.MonthFlow[]>("economy_monthly", { period }),
  topValueCards: (limit = 5) => call<T.TopCard[]>("top_value_cards", { limit }),
  valueSeries: (months = 12) => call<T.ValuePoint[]>("value_series", { months }),
  valuationAdd: (input: { cardId: number; valueCents: number; source?: string | null; valuedAt?: string | null }) =>
    call<number>("valuation_add", { input }),
  valuationDelete: (id: number) => call<void>("valuation_delete", { id }),

  backupSettingsGet: () => call<T.BackupSettings>("backup_settings_get"),
  backupSettingsSet: (input: T.BackupSettings) => call<void>("backup_settings_set", { input }),
  backupList: () => call<T.BackupList>("backup_list"),
  backupCreate: () => call<T.BackupItem>("backup_create"),
  exportFull: (path: string) => call<T.BackupItem>("export_full", { path }),
  backupCancel: () => call<void>("backup_cancel"),
  backupStatus: () => call<T.BackupProgress | null>("backup_status"),
  backupDelete: (path: string) => call<void>("backup_delete", { path }),
  backupVerify: (path: string) => call<T.VerifyReport>("backup_verify", { path }),
  backupRestore: (path: string, keepCurrent: boolean) => call<T.VerifyReport>("backup_restore", { path, keepCurrent }),

  customFieldsList: () => call<T.CustomField[]>("custom_fields_list"),
  customFieldSave: (input: { id?: number; name: string; scope: T.FieldScope; fieldType: T.FieldType; options: string[] }) =>
    call<number>("custom_field_save", { input }),
  customFieldDelete: (id: number) => call<void>("custom_field_delete", { id }),
  customFieldsReorder: (ids: number[]) => call<void>("custom_fields_reorder", { ids }),
  customValuesSet: (scope: T.FieldScope, entityId: number, values: { fieldId: number; value: string | null }[]) =>
    call<void>("custom_values_set", { scope, entityId, values }),

  exportTabular: (path: string) => call<T.ExportResult>("export_tabular", { path }),
  importPreview: (path: string, sheet: string | null) => call<T.ImportPreview>("import_preview", { path, sheet }),
  importValidate: (path: string, sheet: string | null, mapping: Record<string, number>) =>
    call<T.ImportValidation>("import_validate", { path, sheet, mapping }),
  importCommit: (path: string, sheet: string | null, mapping: Record<string, number>, onDuplicate: "skip" | "update") =>
    call<T.ImportResult>("import_commit", { path, sheet, mapping, options: { onDuplicate } }),
};

export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "Error inesperado";
}
