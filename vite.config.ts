import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => {
  return {
    plugins: [
      react({
        compiler: {
          compilationMode: 'annotation',
        },
      }),
      tailwindcss(),
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      alias: {
        '@': path.resolve(import.meta.dirname, './src'),
        '@shared': path.resolve(import.meta.dirname, './shared'),
        'monaco-editor/esm/vs/editor/editor.api.js': path.resolve(
          import.meta.dirname,
          './src/services/collaboration/monaco-api-shim.ts'
        ),
        'monaco-editor': path.resolve(
          import.meta.dirname,
          './src/services/collaboration/monaco-api-shim.ts'
        ),
      },
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'react/compiler-runtime',
        'clsx',
        'zod',
        'lucide-react',
        'lucide-react/dist/esm/icons/arrow-right',
        'lucide-react/dist/esm/icons/book-open',
        'lucide-react/dist/esm/icons/clock',
        'lucide-react/dist/esm/icons/code-2',
        'lucide-react/dist/esm/icons/columns',
        'lucide-react/dist/esm/icons/compass',
        'lucide-react/dist/esm/icons/corner-down-left',
        'lucide-react/dist/esm/icons/file-code',
        'lucide-react/dist/esm/icons/git-compare',
        'lucide-react/dist/esm/icons/menu',
        'lucide-react/dist/esm/icons/more-horizontal',
        'lucide-react/dist/esm/icons/panel-left',
        'lucide-react/dist/esm/icons/plus',
        'lucide-react/dist/esm/icons/rotate-ccw',
        'lucide-react/dist/esm/icons/save',
        'lucide-react/dist/esm/icons/search',
        'lucide-react/dist/esm/icons/settings',
        'lucide-react/dist/esm/icons/shield-alert',
        'lucide-react/dist/esm/icons/shield-check',
        'lucide-react/dist/esm/icons/sparkles',
        'lucide-react/dist/esm/icons/user-check',
        'lucide-react/dist/esm/icons/users',
        'lucide-react/dist/esm/icons/wifi',
        'lucide-react/dist/esm/icons/wifi-off',
        'lucide-react/dist/esm/icons/wrench',
        'lucide-react/dist/esm/icons/x',
        'react-aria-components',
        '@monaco-editor/react',
        'react-window',
        'tinykeys',
        'fflate',
        'minisearch',
        'yjs',
        'y-monaco',
        'y-protocols/awareness',
        'y-protocols/sync',
        'lib0/decoding',
        'lib0/encoding',
        '@google/genai',
      ],
    },
    define: {
      ...(command === 'build' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {}),
      global: 'globalThis',
    },
    build: {
      chunkSizeWarningLimit: 600,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'aria-vendor',
                test: /[\\/]node_modules[\\/](react-aria|react-aria-components|@react-aria|@react-stately)[\\/]/,
                priority: 20,
              },
              {
                name: 'yjs-runtime',
                test: /[\\/]node_modules[\\/](yjs|y-protocols|lib0|y-monaco)[\\/]/,
                priority: 18,
              },
              {
                name: 'monaco-vendor',
                test: /[\\/]node_modules[\\/](monaco-editor|@monaco-editor)[\\/]/,
                priority: 10,
              },
              {
                name: 'archive-vendor',
                test: /[\\/]node_modules[\\/]fflate[\\/]/,
                priority: 9,
              },
              {
                name: 'icons-vendor',
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
                priority: 8,
              },
              {
                name: 'shared-foundation',
                test: /[\\/]node_modules[\\/]clsx[\\/]|[\\/]shared[\\/](config|constants|errors|flags|logging|types|utils|when|crypto|metrics|stores)[\\/]|[\\/]src[\\/](constants|types|registries|examples)[\\/]/,
                priority: 14,
              },
              {
                name: 'studio-services',
                test: /[\\/]src[\\/]services[\\/](auth|config|errors|flags|logging|settings|shell|storage|telemetry|verification|vfs|stores|ai|execution|navigation|project-repository)/,
                priority: 13,
              },
              {
                name: 'studio-shell',
                test: /[\\/]src[\\/](shared|context|hooks)[\\/]|[\\/]src[\\/]components[\\/](shell|editor)[\\/]|[\\/]src[\\/]components[\\/]navigation[\\/]StatusBar\.tsx$/,
                priority: 12,
              },
              {
                name: 'shared-domain',
                test: /[\\/]shared[\\/](mcp|translation|formalization|automation|document|search|notebook|blueprint|archive|collaboration|observability|proof)[\\/]/,
                priority: 8,
              },
              {
                name: 'proof-tooling',
                test: /[\\/]src[\\/]components[\\/](proof|autocorrect|lean-tooling)[\\/]/,
                priority: 5,
              },
              {
                name: 'discovery-panel',
                test: /[\\/]shared[\\/]discovery[\\/]|[\\/]src[\\/](components[\\/]discovery|services[\\/]discovery)[\\/]/,
                priority: 6,
              },
              {
                name: 'femev-workspace',
                test: /[\\/]src[\\/]components[\\/]femev[\\/]/,
                priority: 5,
              },
              {
                name: 'studio-modals',
                test: /[\\/]src[\\/]components[\\/](auth|settings|storage|secrets|scaffold|gallery|collaboration)[\\/]/,
                priority: 4,
              },
              {
                name: 'workbench-drawers',
                test: /[\\/]src[\\/]components[\\/](chat|interaction|notebook|memory|mcp|project)[\\/]|[\\/]src[\\/]components[\\/]navigation[\\/](NavigationDrawer|CommandPalette)\.tsx$/,
                priority: 4,
              },
            ],
          },
        },
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      ...(process.env.POLYGLOT_ENABLE_CROSS_ORIGIN_ISOLATION === 'true'
        ? {
            headers: {
              'Cross-Origin-Opener-Policy': 'same-origin',
              'Cross-Origin-Embedder-Policy':
                process.env.POLYGLOT_COEP_POLICY?.trim().toLowerCase() === 'require-corp'
                  ? 'require-corp'
                  : 'credentialless',
            },
          }
        : {}),
    },
  };
});
