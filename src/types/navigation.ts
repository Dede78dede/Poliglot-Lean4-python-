/**
 * Phase 9.1: Navigation Foundation & Command Architecture Types
 * Governs Context Key Service, When-Clause Parser, Command Registry,
 * Keybinding Resolver, Menu Bar, Command Palette, and Status Bar.
 */

export const COMMAND_CATEGORIES = [
  'File',
  'Edit',
  'View',
  'Runtime',
  'Proof',
  'Tools',
  'Collaboration',
  'Help',
] as const;
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number];

export const CONTEXT_KEYS = [
  // Editor focus & cursor (4)
  'editorFocus',
  'editorReadonly',
  'editorHasSelection',
  'editorLangId',
  // Language & toolchain (3)
  'leanFile',
  'pythonFile',
  'leanToolchainMismatch',
  // Proof context (3)
  'hasOpenGoal',
  'hasActiveProof',
  'proofSearchRunning',
  // Drawer / pane visibility & focus (5)
  'drawerOpen',
  'drawerTab',
  'fileExplorerFocus',
  'infoviewFocus',
  'outputFocus',
  // Workspace & session (3)
  'workspaceExists',
  'hasUnsavedChanges',
  'sessionPinned',
  // Collaboration (3)
  'collaborationActive',
  'collaborationRole',
  'presenceCount',
  // AI & Providers (2)
  'llmProviderConfigured',
  'aiConsentGiven',
  // Runtime engines (3)
  'pyodideReady',
  'kiminaReady',
  'pantographReady',
  // UI Meta (2)
  'commandPaletteOpen',
  'menuBarActive',
] as const;
export type ContextKey = (typeof CONTEXT_KEYS)[number];

export type ContextValue = string | number | boolean | readonly string[] | undefined;

export type ContextSnapshot = Readonly<Record<ContextKey, ContextValue>>;

export interface Disposable {
  dispose(): void;
}

// When-Clause AST Types
export type WhenUnaryOperator = '!';
export type WhenBinaryOperator =
  | '&&'
  | '||'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '=~'
  | 'in'
  | 'not in';

export interface WhenIdentifierNode {
  readonly type: 'identifier';
  readonly name: string;
}

export interface WhenLiteralNode {
  readonly type: 'literal';
  readonly value: ContextValue;
}

export interface WhenUnaryNode {
  readonly type: 'unary';
  readonly operator: WhenUnaryOperator;
  readonly operand: WhenASTNode;
}

export interface WhenBinaryNode {
  readonly type: 'binary';
  readonly operator: WhenBinaryOperator;
  readonly left: WhenASTNode;
  readonly right: WhenASTNode;
}

export interface WhenGroupNode {
  readonly type: 'group';
  readonly expression: WhenASTNode;
}

export type WhenASTNode =
  | WhenIdentifierNode
  | WhenLiteralNode
  | WhenUnaryNode
  | WhenBinaryNode
  | WhenGroupNode;

export interface CommandPayloadMap {
  readonly 'file.newProject': readonly [];
  readonly 'file.openProject': readonly [projectId?: string];
  readonly 'file.save': readonly [];
  readonly 'file.saveAs': readonly [];
  readonly 'file.exportZip': readonly [];
  readonly 'file.importZip': readonly [];
  readonly 'file.importGithub': readonly [];
  readonly 'file.closeWorkspace': readonly [];
  readonly 'file.recentProjects': readonly [];
  readonly 'editor.undo': readonly [];
  readonly 'editor.redo': readonly [];
  readonly 'editor.find': readonly [query?: string];
  readonly 'editor.replace': readonly [];
  readonly 'editor.format': readonly [];
  readonly 'editor.formatSelection': readonly [];
  readonly 'editor.quickFix': readonly [];
  readonly 'editor.fixAllInFile': readonly [];
  readonly 'editor.gotoLine': readonly [line?: number];
  readonly 'editor.gotoDefinition': readonly [];
  readonly 'editor.findReferences': readonly [];
  readonly 'view.toggleExplorer': readonly [];
  readonly 'view.toggleDrawer': readonly [];
  readonly 'view.toggleInfoview': readonly [];
  readonly 'view.toggleOutput': readonly [];
  readonly 'view.toggleStatusBar': readonly [];
  readonly 'view.zenMode': readonly [];
  readonly 'view.resetLayout': readonly [];
  readonly 'runtime.run': readonly [];
  readonly 'runtime.check': readonly [];
  readonly 'runtime.configurePyodide': readonly [];
  readonly 'runtime.configureLean': readonly [];
  readonly 'runtime.selectToolchain': readonly [toolchain?: string];
  readonly 'proof.autoprove': readonly [];
  readonly 'proof.search': readonly [];
  readonly 'proof.duper': readonly [];
  readonly 'proof.disprove': readonly [];
  readonly 'proof.simplify': readonly [];
  readonly 'proof.extractStates': readonly [];
  readonly 'proof.syncBlueprint': readonly [];
  readonly 'proof.openBlueprint': readonly [];
  readonly 'proof.freezeNode': readonly [nodeId?: string];
  readonly 'proof.unfreezeNode': readonly [nodeId?: string];
  readonly 'proof.claimNode': readonly [nodeId?: string];
  readonly 'proof.configurePantograph': readonly [];
  readonly 'tools.commandPalette': readonly [];
  readonly 'tools.discovery': readonly [];
  readonly 'tools.memory': readonly [];
  readonly 'tools.autocorrect': readonly [];
  readonly 'tools.cloudSync': readonly [];
  readonly 'tools.llmProviders': readonly [];
  readonly 'tools.preferences': readonly [];
  readonly 'tools.vault': readonly [];
  readonly 'tools.gallery': readonly [];
  readonly 'tools.mcpTools': readonly [];
  readonly 'tools.femevWorkflow': readonly [];
  readonly 'collab.invite': readonly [];
  readonly 'collab.ledger': readonly [];
  readonly 'collab.presence': readonly [];
  readonly 'collab.shareWorkspace': readonly [];
  readonly 'help.documentation': readonly [];
  readonly 'help.shortcuts': readonly [];
  readonly 'help.reportIssue': readonly [];
  readonly 'help.about': readonly [];
  readonly 'help.checkUpdates': readonly [];
}

export type KnownCommandId = keyof CommandPayloadMap;

// Command & Keybinding Types
export interface CommandRegistration {
  readonly id: string;
  readonly title: string;
  readonly category: CommandCategory;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly handler: (...args: readonly any[]) => unknown;
  readonly description?: string;
  readonly when?: string;
  readonly icon?: string;
  readonly keybinding?: string;
  readonly precondition?: string;
}

export interface KeybindingRegistration {
  readonly commandId: string;
  readonly key: string; // tinykeys format e.g. "$mod+k", "ctrl+k ctrl+s"
  readonly when?: string;
  readonly mac?: string;
  readonly weight?: number;
}

// Menu Bar Types
export interface MenuItemDescriptor {
  readonly id: string;
  readonly label: string;
  readonly commandId?: string;
  readonly keybinding?: string;
  readonly when?: string;
  readonly checked?: boolean | string;
  readonly disabled?: boolean | string;
  readonly submenu?: readonly MenuItemDescriptor[];
  readonly separator?: boolean;
}

export interface MenuDescriptor {
  readonly id: string;
  readonly label: string;
  readonly items: readonly MenuItemDescriptor[];
}

// Status Bar Types
export type StatusBarItemAlignment = 'left' | 'center' | 'right';

export interface StatusBarItemDescriptor {
  readonly id: string;
  readonly text: string;
  readonly tooltip?: string;
  readonly alignment: StatusBarItemAlignment;
  readonly priority: number;
  readonly commandId?: string;
  readonly icon?: string;
  readonly visible?: boolean;
  readonly color?: string;
}
