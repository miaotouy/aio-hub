// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AssetGroupBy, AssetSortBy } from "../../types/asset-management";
export interface AssetManagerViewConfig {
  viewMode: "grid" | "list";
  gridCardSize: "large" | "medium" | "small";
  sortBy: AssetSortBy;
  groupBy: AssetGroupBy;
  sidebarCollapsed: boolean;
  searchQuery: string;
}
export interface DocumentConversionConfig {
  autoConvertLegacyDoc: boolean;
  preferredProvider:
    "auto" | "libreOffice" | "microsoftWord" | "abiWord" | "textutil";
  libreOfficePath: string;
  abiWordPath: string;
  timeoutSeconds: number;
  isolatedProfile: boolean;
}
export const defaultAssetView = (): AssetManagerViewConfig => ({
  viewMode: "grid",
  gridCardSize: "medium",
  sortBy: "date",
  groupBy: "month",
  sidebarCollapsed: false,
  searchQuery: "",
});
export const defaultDocumentConversion = (): DocumentConversionConfig => ({
  autoConvertLegacyDoc: true,
  preferredProvider: "auto",
  libreOfficePath: "",
  abiWordPath: "",
  timeoutSeconds: 120,
  isolatedProfile: true,
});
export interface AssetSettingsDomains {
  view: AssetManagerViewConfig;
  conversion: DocumentConversionConfig;
}
export type AssetSettingsDomain = keyof AssetSettingsDomains;
export interface AssetSettingsSnapshot<T> {
  config: T;
  revision: string;
}
export interface AssetSettingsSave<T> {
  operationId: string;
  expectedRevision: string;
  config: T;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const invalid = (): never => {
  throw Error("资产管理设置字段无效，请检查后重试");
};
export function normalizeAssetSettings<D extends AssetSettingsDomain>(
  domain: D,
  raw: unknown,
  full = false
): AssetSettingsDomains[D] {
  if (!object(raw)) return invalid();
  const defaults =
    domain === "view" ? defaultAssetView() : defaultDocumentConversion();
  if (
    full &&
    (Object.keys(raw).some(
      (k) => !Object.prototype.hasOwnProperty.call(defaults, k)
    ) ||
      Object.keys(defaults).some((k) => raw[k] === undefined))
  )
    invalid();
  const config = Object.fromEntries(
    Object.entries(defaults).map(([k, v]) => [
      k,
      raw[k] === undefined ? v : raw[k],
    ])
  );
  if (domain === "view") {
    if (
      !["grid", "list"].includes(config.viewMode) ||
      !["large", "medium", "small"].includes(config.gridCardSize) ||
      !["date", "name", "size"].includes(config.sortBy) ||
      !["month", "type", "origin", "source-module", "none"].includes(
        config.groupBy
      ) ||
      typeof config.sidebarCollapsed !== "boolean" ||
      typeof config.searchQuery !== "string" ||
      config.searchQuery.length > 32768
    )
      invalid();
  } else {
    if (!full) {
      const aliases: Record<string, string> = {
        libreoffice: "libreOffice",
        libre_office: "libreOffice",
        microsoft_word: "microsoftWord",
        word: "microsoftWord",
        abiword: "abiWord",
        abi_word: "abiWord",
      };
      if (typeof config.preferredProvider === "string")
        config.preferredProvider =
          aliases[config.preferredProvider] ?? config.preferredProvider;
      if (
        typeof config.timeoutSeconds === "number" &&
        Number.isFinite(config.timeoutSeconds)
      )
        config.timeoutSeconds = Math.max(
          10,
          Math.min(1800, config.timeoutSeconds)
        );
    }
    if (
      typeof config.autoConvertLegacyDoc !== "boolean" ||
      typeof config.isolatedProfile !== "boolean" ||
      !["auto", "libreOffice", "microsoftWord", "abiWord", "textutil"].includes(
        config.preferredProvider
      ) ||
      typeof config.timeoutSeconds !== "number" ||
      !Number.isFinite(config.timeoutSeconds) ||
      config.timeoutSeconds < 10 ||
      config.timeoutSeconds > 1800 ||
      [config.libreOfficePath, config.abiWordPath].some(
        (v) => typeof v !== "string" || v.length > 32768 || v.includes("\0")
      )
    )
      invalid();
    config.libreOfficePath = config.libreOfficePath.trim();
    config.abiWordPath = config.abiWordPath.trim();
  }
  return config as unknown as AssetSettingsDomains[D];
}
