import React from 'react';
import type { Project } from '../../types/projects';
import type { SupportedLanguage } from '../../types/language';
import { settingsStore } from '../../services/settings/settings-store';
import { useStoreSelector } from '../../services/stores/use-store-selector';
import { useStorageProvider } from '../../context/StorageContext';

const CommandPalette = React.lazy(() =>
  import('../navigation/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const AuthModal = React.lazy(() =>
  import('../auth/AuthModal').then((m) => ({ default: m.AuthModal })),
);
const SettingsModal = React.lazy(() =>
  import('../settings/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const StorageModal = React.lazy(() =>
  import('../storage/StorageModal').then((m) => ({ default: m.StorageModal })),
);
const ProjectDrawer = React.lazy(() =>
  import('../project/ProjectDrawer').then((m) => ({ default: m.ProjectDrawer })),
);
const AutoCorrectionPanel = React.lazy(() =>
  import('../autocorrect/AutoCorrectionPanel').then((m) => ({ default: m.AutoCorrectionPanel })),
);
const ProofAutomationPanel = React.lazy(() =>
  import('../proof/ProofAutomationPanel').then((m) => ({ default: m.ProofAutomationPanel })),
);
const FemevDrawer = React.lazy(() =>
  import('../femev/FemevDrawer').then((m) => ({ default: m.FemevDrawer })),
);
const BlueprintWorkspaceModal = React.lazy(() =>
  import('../collaboration/BlueprintWorkspaceModal').then((m) => ({
    default: m.BlueprintWorkspaceModal,
  })),
);
const SecretsManager = React.lazy(() =>
  import('../secrets/SecretsManager').then((m) => ({ default: m.SecretsManager })),
);
const McpToolsDrawer = React.lazy(() =>
  import('../mcp/McpToolsDrawer').then((m) => ({ default: m.McpToolsDrawer })),
);
const FiveTierMemoryDrawer = React.lazy(() =>
  import('../memory/FiveTierMemoryDrawer').then((m) => ({ default: m.FiveTierMemoryDrawer })),
);
const ProjectDiscoveryModal = React.lazy(() =>
  import('../discovery/ProjectDiscoveryModal').then((m) => ({ default: m.ProjectDiscoveryModal })),
);
const NewProjectModal = React.lazy(() =>
  import('../scaffold/NewProjectModal').then((m) => ({ default: m.NewProjectModal })),
);

export interface WorkspaceModalsHostProps {
  readonly isAuthModalOpen: boolean;
  readonly onCloseAuthModal: () => void;
  readonly isCommandPaletteOpen: boolean;
  readonly onCloseCommandPalette: () => void;
  readonly isProjectDrawerOpen: boolean;
  readonly onCloseProjectDrawer: () => void;
  readonly onOpenZipDialog: () => void;
  readonly isAutoCorrectOpen: boolean;
  readonly onCloseAutoCorrect: () => void;
  readonly currentCode: string;
  readonly currentLanguage: SupportedLanguage;
  readonly compilerOutputText: string;
  readonly onUpdateBuffer: (content: string) => void;
  readonly isProofAutomationOpen: boolean;
  readonly onCloseProofAutomation: () => void;
  readonly currentProject: Project | null;
  readonly isFemevDrawerOpen: boolean;
  readonly onCloseFemevDrawer: () => void;
  readonly onApplyCodeInEditor: (code: string, targetLang?: 'lean4' | 'python', filePath?: string) => void;
  readonly isBlueprintModalOpen: boolean;
  readonly onCloseBlueprintModal: () => void;
  readonly isSecretsOpen: boolean;
  readonly onCloseSecrets: () => void;
  readonly isMcpDrawerOpen: boolean;
  readonly onCloseMcpDrawer: () => void;
  readonly isMemoryDrawerOpen: boolean;
  readonly onCloseMemoryDrawer: () => void;
  readonly onRestoreProject: (project: Project) => void;
  readonly isDiscoveryModalOpen: boolean;
  readonly onCloseDiscoveryModal: () => void;
  readonly isNewProjectModalOpen: boolean;
  readonly onCloseNewProjectModal: () => void;
  readonly onNavigateEditor: () => void;
}

export function WorkspaceModalsHost({
  isAuthModalOpen,
  onCloseAuthModal,
  isCommandPaletteOpen,
  onCloseCommandPalette,
  isProjectDrawerOpen,
  onCloseProjectDrawer,
  onOpenZipDialog,
  isAutoCorrectOpen,
  onCloseAutoCorrect,
  currentCode,
  currentLanguage,
  compilerOutputText,
  onUpdateBuffer,
  isProofAutomationOpen,
  onCloseProofAutomation,
  currentProject,
  isFemevDrawerOpen,
  onCloseFemevDrawer,
  onApplyCodeInEditor,
  isBlueprintModalOpen,
  onCloseBlueprintModal,
  isSecretsOpen,
  onCloseSecrets,
  isMcpDrawerOpen,
  onCloseMcpDrawer,
  isMemoryDrawerOpen,
  onCloseMemoryDrawer,
  onRestoreProject,
  isDiscoveryModalOpen,
  onCloseDiscoveryModal,
  isNewProjectModalOpen,
  onCloseNewProjectModal,
  onNavigateEditor,
}: WorkspaceModalsHostProps): React.JSX.Element {
  const isSettingsModalOpen = useStoreSelector(settingsStore, (s) => s.isModalOpen);
  const { isModalOpen: isStorageModalOpen } = useStorageProvider();

  return (
    <React.Suspense fallback={null}>
      {isCommandPaletteOpen && (
        <CommandPalette isOpen={isCommandPaletteOpen} onClose={onCloseCommandPalette} />
      )}
      {isAuthModalOpen && <AuthModal isOpen={isAuthModalOpen} onClose={onCloseAuthModal} />}
      {isSettingsModalOpen && <SettingsModal />}
      {isStorageModalOpen && <StorageModal />}
      {isProjectDrawerOpen && (
        <ProjectDrawer
          isOpen={isProjectDrawerOpen}
          onClose={onCloseProjectDrawer}
          onOpenZipDialog={onOpenZipDialog}
        />
      )}
      {isAutoCorrectOpen && (
        <AutoCorrectionPanel
          isOpen={isAutoCorrectOpen}
          onClose={onCloseAutoCorrect}
          currentCode={currentCode}
          language={currentLanguage}
          onApplyFix={onUpdateBuffer}
          compilerOutput={compilerOutputText}
        />
      )}
      {isProofAutomationOpen && (
        <ProofAutomationPanel
          isOpen={isProofAutomationOpen}
          onClose={onCloseProofAutomation}
          currentCode={currentCode}
          language={currentLanguage}
          onApplyCode={onUpdateBuffer}
          currentWorkspaceId={currentProject?.id}
        />
      )}
      {isFemevDrawerOpen && (
        <FemevDrawer
          isOpen={isFemevDrawerOpen}
          onClose={onCloseFemevDrawer}
          onApplyCodeToEditor={(code, lang) => onApplyCodeInEditor(code, lang)}
        />
      )}
      {isBlueprintModalOpen && (
        <BlueprintWorkspaceModal
          isOpen={isBlueprintModalOpen}
          onClose={onCloseBlueprintModal}
          onOpenInEditor={(code, lang, filePath) => onApplyCodeInEditor(code, lang, filePath)}
        />
      )}
      {isSecretsOpen && <SecretsManager isOpen={isSecretsOpen} onClose={onCloseSecrets} />}
      {isMcpDrawerOpen && <McpToolsDrawer isOpen={isMcpDrawerOpen} onClose={onCloseMcpDrawer} />}
      {isMemoryDrawerOpen && (
        <FiveTierMemoryDrawer
          isOpen={isMemoryDrawerOpen}
          onClose={onCloseMemoryDrawer}
          currentProject={currentProject}
          onRestoreProject={onRestoreProject}
        />
      )}
      {isDiscoveryModalOpen && (
        <ProjectDiscoveryModal
          isOpen={isDiscoveryModalOpen}
          onClose={onCloseDiscoveryModal}
          onImportProject={onRestoreProject}
        />
      )}
      {isNewProjectModalOpen && (
        <NewProjectModal
          isOpen={isNewProjectModalOpen}
          onClose={onCloseNewProjectModal}
          onProjectCreated={onNavigateEditor}
        />
      )}
    </React.Suspense>
  );
}
