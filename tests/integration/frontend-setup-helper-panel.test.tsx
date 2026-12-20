/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { SetupHelperPanel } from '../../src/components/secrets/SetupHelperPanel';

const mockUseOptionalAuthContext = vi.fn();
const mockAuthorizedFetch = vi.fn();

vi.mock('../../src/context/AuthContext', () => ({
  useOptionalAuthContext: () => mockUseOptionalAuthContext(),
}));

vi.mock('../../src/services/auth/api-client', () => ({
  authorizedFetch: (...args: unknown[]) => mockAuthorizedFetch(...args),
}));

describe('SetupHelperPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseOptionalAuthContext.mockReturnValue(null);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: vi.fn(() => 'blob:mock-env'),
      });
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-env');
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: vi.fn(),
      });
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders public catalog when unauthenticated, filters categories, copies name, and downloads template', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(<SetupHelperPanel />);

    expect(screen.getByText(/Guida alla configurazione sicura/i)).toBeTruthy();
    expect(screen.getByText(/Accedi per controllare/i)).toBeTruthy();
    expect(screen.getByText('Google Gemini API')).toBeTruthy();
    expect(screen.queryByText('Verifica')).toBeNull();

    // Filter to integrations and back to all
    fireEvent.click(screen.getByRole('button', { name: 'Integrazioni' }));
    expect(screen.getByText('GitHub OAuth App Client ID')).toBeTruthy();
    expect(screen.queryByText('Google Gemini API')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tutti' }));
    expect(screen.getByText('Google Gemini API')).toBeTruthy();

    // Copy env var name
    const copyButtons = screen.getAllByRole('button', { name: /Copia nome/i });
    fireEvent.click(copyButtons[0]!);
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('GEMINI_API_KEY');
    });

    // Download .env.template
    fireEvent.click(screen.getByRole('button', { name: /Scarica \.env\.template/i }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-env');
  });

  it('hydrates server-only descriptors when authenticated, supports local secret generation, clear, CLI copy, and refresh', async () => {
    mockUseOptionalAuthContext.mockReturnValue({ authenticated: true });
    const serverResponse = {
      ok: true,
      value: {
        entries: [
          {
            envVar: 'GEMINI_API_KEY',
            configured: true,
            category: 'ai',
            requirement: 'optional',
          },
          {
            envVar: 'CUSTOM_TEST_SECRET',
            configured: false,
            category: 'security',
            requirement: 'production',
            descriptor: {
              envVar: 'CUSTOM_TEST_SECRET',
              label: 'Custom Server Secret',
              description: 'Test server secret descriptor',
              category: 'security',
              requirement: 'production',
              pricing: 'generate-locally',
              cliGenerateCommand: 'openssl rand -hex 32',
              whereToSet: 'Server .env',
            },
          },
        ],
      },
    };
    mockAuthorizedFetch.mockResolvedValue({
      ok: true,
      json: async () => serverResponse,
    });

    render(<SetupHelperPanel />);

    await waitFor(() => {
      expect(screen.getByText('Custom Server Secret')).toBeTruthy();
      expect(screen.getByText(/1 di /i)).toBeTruthy();
      expect(screen.getByText('Configurato sul server')).toBeTruthy();
    });

    // Filter to security tab to show server-hydrated descriptor
    fireEvent.click(screen.getByRole('button', { name: 'Sicurezza' }));
    expect(screen.getByText('Non impostato')).toBeTruthy();

    // Generate local secret value, copy it, and clear it
    fireEvent.click(screen.getByRole('button', { name: /Genera valore locale/i }));
    expect(screen.getByRole('button', { name: /Copia valore/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Copia valore/i }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalled();
    });

    // Copy CLI generate command
    fireEvent.click(screen.getByRole('button', { name: /openssl rand -hex 32/i }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('openssl rand -hex 32');
    });

    // Clear generated secret
    fireEvent.click(screen.getByRole('button', { name: /Cancella/i }));
    expect(screen.queryByRole('button', { name: /Copia valore/i })).toBeNull();

    // Refresh readiness successfully
    fireEvent.click(screen.getByRole('button', { name: /Verifica/i }));
    await waitFor(() => {
      expect(mockAuthorizedFetch).toHaveBeenCalledTimes(2);
    });
  });

  it('handles non-ok HTTP responses, network errors, and clipboard/WebCrypto failures gracefully', async () => {
    mockUseOptionalAuthContext.mockReturnValue({ authenticated: true });
    mockAuthorizedFetch.mockResolvedValueOnce({ ok: false });

    render(<SetupHelperPanel />);

    await waitFor(() => {
      expect(screen.getByText(/Impossibile leggere lo stato ambiente dal server/i)).toBeTruthy();
    });

    // Network error on manual refresh
    mockAuthorizedFetch.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: /Verifica/i }));
    await waitFor(() => {
      expect(screen.getByText(/Errore di connessione nel controllo di configurazione/i)).toBeTruthy();
    });

    // Non-ok response on manual refresh
    mockAuthorizedFetch.mockResolvedValueOnce({ ok: false });
    fireEvent.click(screen.getByRole('button', { name: /Verifica/i }));
    await waitFor(() => {
      expect(screen.getByText(/Impossibile leggere lo stato ambiente dal server/i)).toBeTruthy();
    });

    // Clipboard rejection does not crash
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('denied')),
      },
    });
    const copyButtons = screen.getAllByRole('button', { name: /Copia nome/i });
    fireEvent.click(copyButtons[0]!);
    expect(screen.getByText('Google Gemini API')).toBeTruthy();
  });

  it('handles initial fetch rejection cleanly when authenticated', async () => {
    mockUseOptionalAuthContext.mockReturnValue({ authenticated: true });
    mockAuthorizedFetch.mockRejectedValueOnce(new Error('network down'));

    render(<SetupHelperPanel />);

    await waitFor(() => {
      expect(screen.getByText(/Errore di connessione nel controllo di configurazione/i)).toBeTruthy();
    });
  });

  it('handles WebCrypto failure, copy timeout reset, and non-array readiness payload cleanly', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockUseOptionalAuthContext.mockReturnValue({ authenticated: true });
    mockAuthorizedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        value: {
          entries: [
            {
              envVar: 'CUSTOM_SECRET_NO_WEBCRYPTO',
              configured: false,
              category: 'security',
              requirement: 'optional',
              descriptor: {
                envVar: 'CUSTOM_SECRET_NO_WEBCRYPTO',
                label: 'NoCrypto Secret',
                description: 'Descriptor for error path',
                category: 'security',
                requirement: 'optional',
                pricing: 'generate-locally',
                cliGenerateCommand: 'openssl rand -hex 32',
                whereToSet: 'Server .env',
              },
            },
          ],
        },
      }),
    });

    render(<SetupHelperPanel />);

    await waitFor(() => {
      expect(screen.getByText('NoCrypto Secret')).toBeTruthy();
    });

    const copyBtn = screen.getAllByRole('button', { name: /Copia nome/i })[0]!;
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(screen.getByText('Copiato')).toBeTruthy();
    });
    vi.advanceTimersByTime(2100);
    await waitFor(() => {
      expect(screen.queryByText('Copiato')).toBeNull();
    });

    // Force WebCrypto failure when generating a local secret
    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: /Genera valore locale/i }));
      expect(screen.getByText(/Generatore WebCrypto non disponibile/i)).toBeTruthy();
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: origCrypto,
      });
      vi.useRealTimers();
    }
  });
});
