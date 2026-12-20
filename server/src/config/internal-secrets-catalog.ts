/**
 * Server-Only Internal Security & Runner Secrets Catalog
 *
 * Kept strictly under `server/` so internal server authentication and runner
 * environment variable names (e.g., admin passcode, encryption keys, runner
 * bearer tokens) are never bundled into client `dist/assets/*.js` chunks.
 */

import type { SetupSecretDescriptor } from '../../../shared/config/setup-secrets-catalog';

export const INTERNAL_SERVER_SECRETS_CATALOG: readonly SetupSecretDescriptor[] = [
  {
    envVar: 'POLYGLOT_PROVENANCE_SECRET',
    label: 'Provenance HMAC Secret',
    description:
      'Chiave HMAC per firmare le attestazioni di verifica formale lato server (minimo 32 caratteri).',
    category: 'security',
    requirement: 'production',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'Obbligatoria in produzione nel file .env / Secret Manager',
  },
  {
    envVar: 'POLYGLOT_SETTINGS_ENCRYPTION_KEY',
    label: 'Settings Vault Encryption Key',
    description:
      'Chiave master server-side per cifrare impostazioni e credenziali con AES-256-GCM e scrypt.',
    category: 'security',
    requirement: 'production',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'Obbligatoria in produzione nel file .env / Secret Manager',
  },
  {
    envVar: 'POLYGLOT_ADMIN_PASSCODE',
    label: 'Admin Login Passcode',
    description:
      'Passcode opzionale di accesso/ripristino admin (minimo 12 caratteri). Lascia vuoto per il setup guidato al primo avvio.',
    category: 'security',
    requirement: 'optional',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -base64 24',
    minLength: 12,
    whereToSet: 'Opzionale in Settings -> Secrets oppure file .env del server',
  },
  {
    envVar: 'POLYGLOT_BOOTSTRAP_TOKEN',
    label: 'Bootstrap Admin Token',
    description:
      'Token API iniziale opzionale per automazione admin (minimo 16 caratteri; valori brevi vengono rifiutati).',
    category: 'security',
    requirement: 'optional',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 16,
    whereToSet: 'Opzionale nel file .env del server',
  },
  {
    envVar: 'POLYGLOT_MCP_SERVER_TOKEN',
    label: 'MCP Server Bearer Token',
    description: 'Token Bearer opzionale per autenticare client MCP esterni verso /mcp.',
    category: 'security',
    requirement: 'self-hosted',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'File .env del server se si espone il server MCP',
  },
  {
    envVar: 'KIMINA_AUTH_TOKEN',
    label: 'Kimina Runner Auth Token',
    description: 'Token Bearer condiviso tra backend Studio e container Kimina Lean Server.',
    category: 'runner',
    requirement: 'production',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'File .env / docker-compose.yml in produzione',
  },
  {
    envVar: 'LEAN_RUNNER_AUTH_TOKEN',
    label: 'Lean Lake Runner Auth Token',
    description: 'Token Bearer condiviso tra backend Studio e container isolato Lean/Lake.',
    category: 'runner',
    requirement: 'production',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'File .env / docker-compose.yml in produzione',
  },
  {
    envVar: 'FEMEV_RUNNER_AUTH_TOKEN',
    label: 'FEMEV Runner Auth Token',
    description: 'Token Bearer opzionale per il daemon isolato FEMEV (quando abilitato).',
    category: 'runner',
    requirement: 'self-hosted',
    pricing: 'generate-locally',
    cliGenerateCommand: 'openssl rand -hex 32',
    minLength: 32,
    whereToSet: 'File .env / docker-compose.yml quando ENABLE_FEMEV=true',
  },
] as const;
