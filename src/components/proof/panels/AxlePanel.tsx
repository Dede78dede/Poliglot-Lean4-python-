import React, { useState, useCallback } from 'react';
import type {
  AxleDisproveResult,
  AxleExtractStatesResult,
  AxleSimplifyResult,
} from '../../../../shared/types/proof-automation';
import { proofAutomationClient } from '../../../services/proof/proof-automation-client';
import { extractErrorInfo } from '../../../../shared/errors/error-utils';
import { AxleConsentModal } from '../proof-automation-shared';
import {
  AxleConsentBanner,
  AxleDisproveOutcome,
  AxleErrorAlert,
  AxleExtractStatesOutcome,
  AxleOperationForm,
  AxleOperationSelector,
  AxleSimplifyOutcome,
} from './AxlePanelParts';

export interface AxlePanelProps {
  readonly currentCode: string;
  readonly onApplyCode: (newCode: string) => void;
}

export type AxleOperation = 'disprove' | 'extract' | 'simplify';

export const AxlePanel: React.FC<AxlePanelProps> = ({
  currentCode,
  onApplyCode,
}) => {
  const [axleConsent, setAxleConsent] = useState<boolean>(false);
  const [showConsentModal, setShowConsentModal] = useState<boolean>(false);
  const [axleOperation, setAxleOperation] = useState<AxleOperation>('disprove');
  const [disproveStatement, setDisproveStatement] = useState<string>('1 = 2');
  const [disproveResult, setDisproveResult] = useState<AxleDisproveResult | null>(null);
  const [extractResult, setExtractResult] = useState<AxleExtractStatesResult | null>(null);
  const [simplifyResult, setSimplifyResult] = useState<AxleSimplifyResult | null>(null);
  const [isAxleRunning, setIsAxleRunning] = useState<boolean>(false);
  const [axleError, setAxleError] = useState<string | null>(null);

  const handleRunAxle = useCallback(async () => {
    if (!axleConsent) {
      setShowConsentModal(true);
      return;
    }

    setIsAxleRunning(true);
    setAxleError(null);

    try {
      if (axleOperation === 'disprove') {
        setDisproveResult(await proofAutomationClient.disprove(disproveStatement, true));
      } else if (axleOperation === 'extract') {
        setExtractResult(await proofAutomationClient.extractProofStates(currentCode, true));
      } else if (axleOperation === 'simplify') {
        setSimplifyResult(await proofAutomationClient.simplifyProof(currentCode, true));
      }
    } catch (err: unknown) {
      const info = extractErrorInfo(err, 'AXLE cloud execution failed');
      if (info.status === 403 || info.code === 'CONSENT_REQUIRED') {
        setShowConsentModal(true);
      }
      setAxleError(info.message);
    } finally {
      setIsAxleRunning(false);
    }
  }, [axleConsent, axleOperation, disproveStatement, currentCode]);

  return (
    <div className="space-y-4">
      <AxleConsentBanner
        axleConsent={axleConsent}
        onToggleConsent={() => setAxleConsent(!axleConsent)}
      />

      <AxleOperationSelector
        axleOperation={axleOperation}
        onSelectOperation={setAxleOperation}
      />

      <AxleOperationForm
        axleOperation={axleOperation}
        disproveStatement={disproveStatement}
        isAxleRunning={isAxleRunning}
        onChangeDisproveStatement={setDisproveStatement}
        onRun={handleRunAxle}
      />

      {axleError && <AxleErrorAlert message={axleError} />}

      {disproveResult && axleOperation === 'disprove' && (
        <AxleDisproveOutcome result={disproveResult} />
      )}

      {extractResult && axleOperation === 'extract' && (
        <AxleExtractStatesOutcome result={extractResult} />
      )}

      {simplifyResult && axleOperation === 'simplify' && (
        <AxleSimplifyOutcome result={simplifyResult} onApplyCode={onApplyCode} />
      )}

      <AxleConsentModal
        show={showConsentModal}
        onClose={() => setShowConsentModal(false)}
        onConfirm={() => {
          setAxleConsent(true);
          setShowConsentModal(false);
        }}
      />
    </div>
  );
};
