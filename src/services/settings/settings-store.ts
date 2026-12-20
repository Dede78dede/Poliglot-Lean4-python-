/**
 * Settings Store (Sprint 11.0.2, Task ST1, ST2 & ST3)
 *
 * Implements centralized settings management with:
 * - Immediate apply
 * - 5-second undo toast tracking
 * - Reset-to-defaults per section (protecting Token Vault credentials)
 * - Strict Zod import/export round-trip
 * - IndexedDB 'polyglot-settings' persistence
 */

import { ExternalStoreBase } from '../../../shared/stores/external-store-base';
import { tokenVault } from '../storage/webcrypto-keystore';
import { featureFlagRegistry } from '../../../shared/flags/feature-flag-registry';
import { createLogger } from '../../../shared/logging/logger';
import { randomHex } from '../../../shared/utils/csprng';
import { deepCloneValue, safeParseJson } from '../../../shared/utils/json';
import { getErrorMessage } from '../../../shared/errors/error-utils';
import {
  DEFAULT_SETTINGS,
  type PolyglotSettings,
  type SettingsCategory,
  type AppearanceSettings,
} from './settings-types';

const ROOT_KEYS = new Set(['editor', 'appearance', 'runtime', 'providers', 'flags', 'mcp', 'chat', 'privacy', 'advanced']);
const EDITOR_KEYS = new Set(['fontSize', 'tabSize', 'wordWrap', 'minimap', 'lineNumbers', 'renderWhitespace', 'bracketPairColorization', 'stickyScroll', 'formatOnSave', 'autoSaveDelay']);
const APPEARANCE_KEYS = new Set(['theme', 'accentColor', 'activityBarSize', 'sidePanelPosition', 'workspaceMode']);
const RUNTIME_KEYS = new Set(['pyodideVersion', 'defaultLeanToolchain', 'containerHealthCheckIntervalMs', 'idleTimeoutMinutes', 'memoryLimitMb']);
const PROVIDER_KEYS = new Set(['id', 'enabled', 'apiKey', 'defaultModel', 'priorityOrder']);
const MCP_KEYS = new Set(['serverEnabled', 'httpTransportEnabled', 'bearerToken', 'toolSearchEnabled', 'gateway']);
const CHAT_KEYS = new Set(['defaultProvider', 'systemPrompt', 'maxToolCalls', 'maxFileEdits', 'streamingEnabled', 'sessionRetentionDays', 'autoArchiveEnabled', 'autoArchiveIdleHours']);
const PRIVACY_KEYS = new Set(['telemetryEnabled', 'localOnlyNoticeAcknowledged']);
const ADVANCED_KEYS = new Set(['debugMode', 'logLevel', 'enableCorrelationHeaders']);

function isUnsafeKey(k: string): boolean {
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(obj).every((k) => allowed.has(k) && !isUnsafeKey(k));
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && v >= min && v <= max;
}

function isOneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v);
}

function parseEditorSection(v: unknown): PolyglotSettings['editor'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, EDITOR_KEYS)) return null;
  if (!isInRange(v.fontSize, 8, 36) || !isInRange(v.tabSize, 1, 8)) return null;
  if (!isOneOf(v.wordWrap, ['on', 'off', 'wordWrapColumn'])) return null;
  if (!isOneOf(v.lineNumbers, ['on', 'off', 'relative'])) return null;
  if (!isOneOf(v.renderWhitespace, ['none', 'boundary', 'selection', 'all'])) return null;
  if (
    typeof v.minimap !== 'boolean' ||
    typeof v.bracketPairColorization !== 'boolean' ||
    typeof v.stickyScroll !== 'boolean' ||
    typeof v.formatOnSave !== 'boolean' ||
    !isInRange(v.autoSaveDelay, 0, 60000)
  ) {
    return null;
  }
  return {
    fontSize: v.fontSize,
    tabSize: v.tabSize,
    wordWrap: v.wordWrap,
    minimap: v.minimap,
    lineNumbers: v.lineNumbers,
    renderWhitespace: v.renderWhitespace,
    bracketPairColorization: v.bracketPairColorization,
    stickyScroll: v.stickyScroll,
    formatOnSave: v.formatOnSave,
    autoSaveDelay: v.autoSaveDelay,
  };
}

function parseAppearanceSection(v: unknown): PolyglotSettings['appearance'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, APPEARANCE_KEYS)) return null;
  if (!isOneOf(v.theme, ['dark', 'light', 'high-contrast', 'system'])) return null;
  if (typeof v.accentColor !== 'string') return null;
  if (!isOneOf(v.activityBarSize, ['default', 'compact'])) return null;
  if (!isOneOf(v.sidePanelPosition, ['left', 'right'])) return null;
  if (v.workspaceMode !== undefined && !isOneOf(v.workspaceMode, ['core', 'lab'])) return null;
  return {
    theme: v.theme,
    accentColor: v.accentColor,
    activityBarSize: v.activityBarSize,
    sidePanelPosition: v.sidePanelPosition,
    ...(v.workspaceMode !== undefined ? { workspaceMode: v.workspaceMode } : {}),
  };
}

function parseRuntimeSection(v: unknown): PolyglotSettings['runtime'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, RUNTIME_KEYS)) return null;
  if (typeof v.pyodideVersion !== 'string' || typeof v.defaultLeanToolchain !== 'string') return null;
  if (
    typeof v.containerHealthCheckIntervalMs !== 'number' || v.containerHealthCheckIntervalMs < 1000 ||
    typeof v.idleTimeoutMinutes !== 'number' || v.idleTimeoutMinutes < 1 ||
    typeof v.memoryLimitMb !== 'number' || v.memoryLimitMb < 128
  ) {
    return null;
  }
  return {
    pyodideVersion: v.pyodideVersion,
    defaultLeanToolchain: v.defaultLeanToolchain,
    containerHealthCheckIntervalMs: v.containerHealthCheckIntervalMs,
    idleTimeoutMinutes: v.idleTimeoutMinutes,
    memoryLimitMb: v.memoryLimitMb,
  };
}

function parseProvidersSection(v: unknown): { ok: true; data: PolyglotSettings['providers'] } | { ok: false; error: string } {
  if (!isPlainObj(v)) return { ok: false, error: 'Invalid providers settings' };
  const result: PolyglotSettings['providers'] = {};
  for (const [k, p] of Object.entries(v)) {
    if (isUnsafeKey(k)) return { ok: false, error: 'Unsafe provider key' };
    if (
      !isPlainObj(p) || !hasOnlyKeys(p, PROVIDER_KEYS) ||
      typeof p.id !== 'string' || typeof p.enabled !== 'boolean' ||
      (p.apiKey !== undefined && typeof p.apiKey !== 'string') ||
      typeof p.defaultModel !== 'string' || typeof p.priorityOrder !== 'number'
    ) {
      return { ok: false, error: `Invalid provider config: ${k}` };
    }
    result[k] = {
      id: p.id,
      enabled: p.enabled,
      ...(p.apiKey !== undefined ? { apiKey: p.apiKey } : {}),
      defaultModel: p.defaultModel,
      priorityOrder: p.priorityOrder,
    };
  }
  return { ok: true, data: result };
}

function parseFlagsSection(v: unknown): { ok: true; data: PolyglotSettings['flags'] } | { ok: false; error: string } {
  if (!isPlainObj(v)) return { ok: false, error: 'Invalid flags settings' };
  const result: PolyglotSettings['flags'] = {};
  for (const [k, val] of Object.entries(v)) {
    if (isUnsafeKey(k) || typeof val !== 'boolean') {
      return { ok: false, error: `Invalid flag entry: ${k}` };
    }
    result[k] = val;
  }
  return { ok: true, data: result };
}

function parseMcpSection(v: unknown): PolyglotSettings['mcp'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, MCP_KEYS)) return null;
  if (
    typeof v.serverEnabled !== 'boolean' ||
    typeof v.httpTransportEnabled !== 'boolean' ||
    typeof v.bearerToken !== 'string' ||
    typeof v.toolSearchEnabled !== 'boolean' ||
    !isOneOf(v.gateway, ['none', 'litellm', 'agentgateway'])
  ) {
    return null;
  }
  return {
    serverEnabled: v.serverEnabled,
    httpTransportEnabled: v.httpTransportEnabled,
    bearerToken: v.bearerToken,
    toolSearchEnabled: v.toolSearchEnabled,
    gateway: v.gateway,
  };
}

function parseChatSection(v: unknown): PolyglotSettings['chat'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, CHAT_KEYS)) return null;
  if (
    typeof v.defaultProvider !== 'string' ||
    typeof v.systemPrompt !== 'string' ||
    !isInRange(v.maxToolCalls, 1, 200) ||
    !isInRange(v.maxFileEdits, 1, 50) ||
    typeof v.streamingEnabled !== 'boolean' ||
    typeof v.sessionRetentionDays !== 'number' || v.sessionRetentionDays < 1 ||
    typeof v.autoArchiveEnabled !== 'boolean' ||
    typeof v.autoArchiveIdleHours !== 'number' || v.autoArchiveIdleHours < 1
  ) {
    return null;
  }
  return {
    defaultProvider: v.defaultProvider,
    systemPrompt: v.systemPrompt,
    maxToolCalls: v.maxToolCalls,
    maxFileEdits: v.maxFileEdits,
    streamingEnabled: v.streamingEnabled,
    sessionRetentionDays: v.sessionRetentionDays,
    autoArchiveEnabled: v.autoArchiveEnabled,
    autoArchiveIdleHours: v.autoArchiveIdleHours,
  };
}

function parsePrivacySection(v: unknown): PolyglotSettings['privacy'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, PRIVACY_KEYS)) return null;
  if (typeof v.telemetryEnabled !== 'boolean' || typeof v.localOnlyNoticeAcknowledged !== 'boolean') {
    return null;
  }
  return {
    telemetryEnabled: v.telemetryEnabled,
    localOnlyNoticeAcknowledged: v.localOnlyNoticeAcknowledged,
  };
}

function parseAdvancedSection(v: unknown): PolyglotSettings['advanced'] | null {
  if (!isPlainObj(v) || !hasOnlyKeys(v, ADVANCED_KEYS)) return null;
  if (
    typeof v.debugMode !== 'boolean' ||
    !isOneOf(v.logLevel, ['debug', 'info', 'warn', 'error']) ||
    typeof v.enableCorrelationHeaders !== 'boolean'
  ) {
    return null;
  }
  return {
    debugMode: v.debugMode,
    logLevel: v.logLevel,
    enableCorrelationHeaders: v.enableCorrelationHeaders,
  };
}

function parsePolyglotSettingsStrict(raw: unknown): { success: true; data: PolyglotSettings } | { success: false; error: Error } {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, ROOT_KEYS)) {
    return { success: false, error: new Error('Invalid or unrecognized root settings key') };
  }
  const editor = parseEditorSection(raw.editor);
  if (!editor) return { success: false, error: new Error('Invalid editor settings') };
  const appearance = parseAppearanceSection(raw.appearance);
  if (!appearance) return { success: false, error: new Error('Invalid appearance settings') };
  const runtime = parseRuntimeSection(raw.runtime);
  if (!runtime) return { success: false, error: new Error('Invalid runtime settings') };
  const providers = parseProvidersSection(raw.providers);
  if (!providers.ok) return { success: false, error: new Error(providers.error) };
  const flags = parseFlagsSection(raw.flags);
  if (!flags.ok) return { success: false, error: new Error(flags.error) };
  const mcp = parseMcpSection(raw.mcp);
  if (!mcp) return { success: false, error: new Error('Invalid mcp settings') };
  const chat = parseChatSection(raw.chat);
  if (!chat) return { success: false, error: new Error('Invalid chat settings') };
  const privacy = parsePrivacySection(raw.privacy);
  if (!privacy) return { success: false, error: new Error('Invalid privacy settings') };
  const advanced = parseAdvancedSection(raw.advanced);
  if (!advanced) return { success: false, error: new Error('Invalid advanced settings') };
  return {
    success: true,
    data: {
      editor,
      appearance,
      runtime,
      providers: providers.data,
      flags: flags.data,
      mcp,
      chat,
      privacy,
      advanced,
    },
  };
}

export { DEFAULT_SETTINGS };

const logger = createLogger('SettingsStore');

let ephemeralVaultKey: string | null = null;
function getEphemeralVaultPassphrase(): string {
  if (ephemeralVaultKey) return ephemeralVaultKey;
  ephemeralVaultKey = randomHex(24);
  return ephemeralVaultKey;
}

export interface SettingsStoreSnapshot {
  readonly settings: PolyglotSettings;
  readonly isModalOpen: boolean;
  readonly activeCategory: SettingsCategory;
  readonly searchQuery: string;
  readonly undoAvailable: boolean;
  readonly undoMessage: string | null;
}

const STORAGE_KEY = 'polyglot.settings';
const IDB_DB_NAME = 'polyglot-settings';
const IDB_STORE_NAME = 'preferences';

export class SettingsStore extends ExternalStoreBase<SettingsStoreSnapshot> {
  private settings: PolyglotSettings;
  private isModalOpen = false;
  private activeCategory: SettingsCategory = 'editor';
  private searchQuery = '';
  private previousSettings: PolyglotSettings | null = null;
  private undoTimer: ReturnType<typeof setTimeout> | null = null;
  private undoMessage: string | null = null;

  constructor() {
    super({
      id: 'settingsStore',
      multiTabSync: true,
      persistToIndexedDb: false,
    });
    this.settings = this.loadInitialSettings();
    applyThemeToDocument(this.settings.appearance.theme);
  }

  protected computeSnapshot(): SettingsStoreSnapshot {
    return {
      settings: this.settings,
      isModalOpen: this.isModalOpen,
      activeCategory: this.activeCategory,
      searchQuery: this.searchQuery,
      undoAvailable: this.previousSettings !== null,
      undoMessage: this.undoMessage,
    };
  }

  private loadInitialSettings(): PolyglotSettings {
    let loaded: PolyglotSettings = deepCloneValue(DEFAULT_SETTINGS);
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = safeParseJson(raw);
          if (parsed.ok) {
            const validated = parsePolyglotSettingsStrict(parsed.value);
            if (validated.success) {
              loaded = validated.data;
            }
          } else {
            logger.warn('Ignoring corrupted localStorage settings JSON', undefined, { error: parsed.error });
          }
        }
      } catch (err: unknown) {
        logger.debug('Falling back to default settings', undefined, { error: getErrorMessage(err) });
      }
    }
    return loaded;
  }

  public applyServerSettings(remoteSettings: PolyglotSettings): void {
    const validated = parsePolyglotSettingsStrict(remoteSettings);
    if (!validated.success) return;
    this.settings = validated.data;
    syncFlagsToRegistry(this.settings.flags);
    applyThemeToDocument(this.settings.appearance.theme);
    this.persist();
    this.notify();
  }

  public openModal(category: SettingsCategory = 'editor'): void {
    this.isModalOpen = true;
    this.activeCategory = category;
    this.notify();
  }

  public closeModal(): void {
    this.isModalOpen = false;
    this.notify();
  }

  public setCategory(category: SettingsCategory): void {
    this.activeCategory = category;
    this.notify();
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query;
    this.notify();
  }

  /**
   * Updates settings with immediate apply and 5-second undo toast
   */
  public updateSettings<K extends keyof PolyglotSettings>(
    category: K,
    patch: Partial<PolyglotSettings[K]>,
    changeDescription?: string
  ): void {
    this.snapshotForUndo(changeDescription ?? `Updated ${String(category)}`);

    this.settings = {
      ...this.settings,
      [category]: {
        ...this.settings[category],
        ...patch,
      },
    };

    // If flags updated, sync to FeatureFlagRegistry
    if (category === 'flags') {
      syncFlagsToRegistry(patch as Record<string, boolean>);
    }
    if (category === 'appearance') {
      applyThemeToDocument(this.settings.appearance.theme);
    }

    this.persist();
    this.notify();
  }

  public updateProviderCredential(providerId: string, apiKey: string, passphrase?: string): void {
    if (apiKey === '••••••••') {
      return;
    }
    this.snapshotForUndo(`Updated credentials for ${providerId}`);
    if (apiKey) {
      const vaultKey = passphrase && passphrase.length >= 4 ? passphrase : getEphemeralVaultPassphrase();
      void tokenVault.storeSecret(providerId, apiKey, vaultKey, {
        label: `API key for ${providerId}`,
      });
    }

    if (this.settings.providers[providerId]) {
      this.settings.providers[providerId].apiKey = apiKey ? '••••••••' : undefined;
    }
    this.persist();
    this.notify();
  }

  private snapshotForUndo(message: string): void {
    if (this.undoTimer) {
      clearTimeout(this.undoTimer);
    }
    this.previousSettings = deepCloneValue(this.settings);
    this.undoMessage = message;

    // Toast expires in 5 seconds
    this.undoTimer = setTimeout(() => {
      this.previousSettings = null;
      this.undoMessage = null;
      this.notify();
    }, 5000);
  }

  public undoLastChange(): boolean {
    if (!this.previousSettings) return false;
    this.settings = this.previousSettings;
    this.previousSettings = null;
    this.undoMessage = null;
    if (this.undoTimer) clearTimeout(this.undoTimer);
    this.persist();
    this.notify();
    return true;
  }

  public resetSectionToDefaults(category: SettingsCategory): void {
    this.snapshotForUndo(`Reset ${category} to defaults`);
    switch (category) {
      case 'editor':
        this.settings.editor = deepCloneValue(DEFAULT_SETTINGS.editor);
        break;
      case 'appearance':
        this.settings.appearance = deepCloneValue(DEFAULT_SETTINGS.appearance);
        break;
      case 'runtime':
        this.settings.runtime = deepCloneValue(DEFAULT_SETTINGS.runtime);
        break;
      case 'mcp':
        this.settings.mcp = deepCloneValue(DEFAULT_SETTINGS.mcp);
        break;
      case 'chat':
        this.settings.chat = deepCloneValue(DEFAULT_SETTINGS.chat);
        break;
      case 'privacy':
        this.settings.privacy = deepCloneValue(DEFAULT_SETTINGS.privacy);
        break;
      case 'advanced':
        this.settings.advanced = deepCloneValue(DEFAULT_SETTINGS.advanced);
        break;
      default:
        break;
    }
    if (category === 'appearance') {
      applyThemeToDocument(this.settings.appearance.theme);
    }
    this.persist();
    this.notify();
  }

  public resetAllToDefaults(): void {
    this.snapshotForUndo('Reset all settings to defaults');
    const preservedProviders = { ...this.settings.providers };
    this.settings = deepCloneValue(DEFAULT_SETTINGS);
    for (const [id, prov] of Object.entries(preservedProviders)) {
      if (this.settings.providers[id]) {
        this.settings.providers[id].apiKey = prov.apiKey;
      }
    }
    this.persist();
    syncFlagsToRegistry(this.settings.flags);
    applyThemeToDocument(this.settings.appearance.theme);
    this.notify();
  }

  public exportJson(): string {
    return JSON.stringify(this.settings, null, 2);
  }

  public importJson(jsonStr: string): { success: boolean; error?: string } {
    try {
      const parsed = JSON.parse(jsonStr);
      const validated = parsePolyglotSettingsStrict(parsed); // Strict check: unknown keys rejected
      if (validated.success === false) {
        throw validated.error;
      }
      this.snapshotForUndo('Imported settings from JSON');
      this.settings = validated.data;
      syncFlagsToRegistry(this.settings.flags);
      applyThemeToDocument(this.settings.appearance.theme);
      this.persist();
      this.notify();
      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private persist(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
      } catch (err: unknown) {
        logger.debug('Failed to persist settings to localStorage', undefined, { error: getErrorMessage(err) });
      }
    }

    if (typeof indexedDB !== 'undefined') {
      try {
        const req = indexedDB.open(IDB_DB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const db = (e.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
            db.createObjectStore(IDB_STORE_NAME);
          }
        };
        req.onsuccess = (e) => {
          const db = (e.target as IDBOpenDBRequest).result;
          const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
          tx.objectStore(IDB_STORE_NAME).put(this.settings, 'active');
        };
      } catch (err: unknown) {
        logger.debug('IndexedDB settings persistence unavailable', undefined, { error: getErrorMessage(err) });
      }
    }
  }
}

export function applyThemeToDocument(theme: AppearanceSettings['theme']): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let resolved: 'dark' | 'light' | 'high-contrast';
  if (theme === 'system') {
    const prefersDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    resolved = prefersDark ? 'dark' : 'light';
  } else {
    resolved = theme;
  }

  root.dataset.theme = resolved;
  if (resolved === 'light') {
    root.classList.remove('dark');
  } else {
    root.classList.add('dark');
  }
}

export function syncFlagsToRegistry(flags: Record<string, boolean>): void {
  for (const [key, val] of Object.entries(flags)) {
    try {
      featureFlagRegistry.set(key as Parameters<typeof featureFlagRegistry.set>[0], val);
    } catch {
      // Ignore unknown flags safely
    }
  }
}

export const settingsStore = new SettingsStore();
