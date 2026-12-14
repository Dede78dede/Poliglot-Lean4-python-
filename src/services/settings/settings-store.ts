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

function hasOnlyKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (!allowed.has(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') return false;
  }
  return true;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parsePolyglotSettingsStrict(raw: unknown): { success: true; data: PolyglotSettings } | { success: false; error: Error } {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, ROOT_KEYS)) {
    return { success: false, error: new Error('Invalid or unrecognized root settings key') };
  }
  const { editor, appearance, runtime, providers, flags, mcp, chat, privacy, advanced } = raw;
  if (
    !isPlainObj(editor) || !hasOnlyKeys(editor, EDITOR_KEYS) ||
    typeof editor.fontSize !== 'number' || editor.fontSize < 8 || editor.fontSize > 36 ||
    typeof editor.tabSize !== 'number' || editor.tabSize < 1 || editor.tabSize > 8 ||
    (editor.wordWrap !== 'on' && editor.wordWrap !== 'off' && editor.wordWrap !== 'wordWrapColumn') ||
    typeof editor.minimap !== 'boolean' ||
    (editor.lineNumbers !== 'on' && editor.lineNumbers !== 'off' && editor.lineNumbers !== 'relative') ||
    (editor.renderWhitespace !== 'none' && editor.renderWhitespace !== 'boundary' && editor.renderWhitespace !== 'selection' && editor.renderWhitespace !== 'all') ||
    typeof editor.bracketPairColorization !== 'boolean' ||
    typeof editor.stickyScroll !== 'boolean' ||
    typeof editor.formatOnSave !== 'boolean' ||
    typeof editor.autoSaveDelay !== 'number' || editor.autoSaveDelay < 0 || editor.autoSaveDelay > 60000
  ) {
    return { success: false, error: new Error('Invalid editor settings') };
  }
  if (
    !isPlainObj(appearance) || !hasOnlyKeys(appearance, APPEARANCE_KEYS) ||
    (appearance.theme !== 'dark' && appearance.theme !== 'light' && appearance.theme !== 'high-contrast' && appearance.theme !== 'system') ||
    typeof appearance.accentColor !== 'string' ||
    (appearance.activityBarSize !== 'default' && appearance.activityBarSize !== 'compact') ||
    (appearance.sidePanelPosition !== 'left' && appearance.sidePanelPosition !== 'right') ||
    (appearance.workspaceMode !== undefined && appearance.workspaceMode !== 'core' && appearance.workspaceMode !== 'lab')
  ) {
    return { success: false, error: new Error('Invalid appearance settings') };
  }
  if (
    !isPlainObj(runtime) || !hasOnlyKeys(runtime, RUNTIME_KEYS) ||
    typeof runtime.pyodideVersion !== 'string' ||
    typeof runtime.defaultLeanToolchain !== 'string' ||
    typeof runtime.containerHealthCheckIntervalMs !== 'number' || runtime.containerHealthCheckIntervalMs < 1000 ||
    typeof runtime.idleTimeoutMinutes !== 'number' || runtime.idleTimeoutMinutes < 1 ||
    typeof runtime.memoryLimitMb !== 'number' || runtime.memoryLimitMb < 128
  ) {
    return { success: false, error: new Error('Invalid runtime settings') };
  }
  if (!isPlainObj(providers)) return { success: false, error: new Error('Invalid providers settings') };
  for (const [k, p] of Object.entries(providers)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return { success: false, error: new Error('Unsafe provider key') };
    if (
      !isPlainObj(p) || !hasOnlyKeys(p, PROVIDER_KEYS) ||
      typeof p.id !== 'string' || typeof p.enabled !== 'boolean' ||
      (p.apiKey !== undefined && typeof p.apiKey !== 'string') ||
      typeof p.defaultModel !== 'string' || typeof p.priorityOrder !== 'number'
    ) {
      return { success: false, error: new Error(`Invalid provider config: ${k}`) };
    }
  }
  if (!isPlainObj(flags)) return { success: false, error: new Error('Invalid flags settings') };
  for (const [k, v] of Object.entries(flags)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || typeof v !== 'boolean') {
      return { success: false, error: new Error(`Invalid flag entry: ${k}`) };
    }
  }
  if (
    !isPlainObj(mcp) || !hasOnlyKeys(mcp, MCP_KEYS) ||
    typeof mcp.serverEnabled !== 'boolean' ||
    typeof mcp.httpTransportEnabled !== 'boolean' ||
    typeof mcp.bearerToken !== 'string' ||
    typeof mcp.toolSearchEnabled !== 'boolean' ||
    (mcp.gateway !== 'none' && mcp.gateway !== 'litellm' && mcp.gateway !== 'agentgateway')
  ) {
    return { success: false, error: new Error('Invalid mcp settings') };
  }
  if (
    !isPlainObj(chat) || !hasOnlyKeys(chat, CHAT_KEYS) ||
    typeof chat.defaultProvider !== 'string' ||
    typeof chat.systemPrompt !== 'string' ||
    typeof chat.maxToolCalls !== 'number' || chat.maxToolCalls < 1 || chat.maxToolCalls > 200 ||
    typeof chat.maxFileEdits !== 'number' || chat.maxFileEdits < 1 || chat.maxFileEdits > 50 ||
    typeof chat.streamingEnabled !== 'boolean' ||
    typeof chat.sessionRetentionDays !== 'number' || chat.sessionRetentionDays < 1 ||
    typeof chat.autoArchiveEnabled !== 'boolean' ||
    typeof chat.autoArchiveIdleHours !== 'number' || chat.autoArchiveIdleHours < 1
  ) {
    return { success: false, error: new Error('Invalid chat settings') };
  }
  if (
    !isPlainObj(privacy) || !hasOnlyKeys(privacy, PRIVACY_KEYS) ||
    typeof privacy.telemetryEnabled !== 'boolean' ||
    typeof privacy.localOnlyNoticeAcknowledged !== 'boolean'
  ) {
    return { success: false, error: new Error('Invalid privacy settings') };
  }
  if (
    !isPlainObj(advanced) || !hasOnlyKeys(advanced, ADVANCED_KEYS) ||
    typeof advanced.debugMode !== 'boolean' ||
    (advanced.logLevel !== 'debug' && advanced.logLevel !== 'info' && advanced.logLevel !== 'warn' && advanced.logLevel !== 'error') ||
    typeof advanced.enableCorrelationHeaders !== 'boolean'
  ) {
    return { success: false, error: new Error('Invalid advanced settings') };
  }
  return { success: true, data: raw as unknown as PolyglotSettings };
}

export { DEFAULT_SETTINGS };

let ephemeralVaultKey: string | null = null;
function getEphemeralVaultPassphrase(): string {
  if (ephemeralVaultKey) return ephemeralVaultKey;
  const bytes = new Uint8Array(24);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  ephemeralVaultKey = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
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
    let loaded: PolyglotSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          const validated = parsePolyglotSettingsStrict(parsed);
          if (validated.success) {
            loaded = validated.data;
          }
        }
      } catch {
        // Fall back to defaults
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
    this.previousSettings = JSON.parse(JSON.stringify(this.settings));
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
        this.settings.editor = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.editor));
        break;
      case 'appearance':
        this.settings.appearance = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.appearance));
        break;
      case 'runtime':
        this.settings.runtime = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.runtime));
        break;
      case 'mcp':
        this.settings.mcp = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.mcp));
        break;
      case 'chat':
        this.settings.chat = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.chat));
        break;
      case 'privacy':
        this.settings.privacy = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.privacy));
        break;
      case 'advanced':
        this.settings.advanced = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.advanced));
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
    this.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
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
      } catch {
        // Ignore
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
      } catch {
        // Ignore in test environments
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
