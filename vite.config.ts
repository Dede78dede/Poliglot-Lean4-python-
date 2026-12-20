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
        'lucide-react',
        'react-aria-components',
        '@monaco-editor/react',
        'react-window',
        'tinykeys',
        'fflate',
        'minisearch',
        'yjs',
        'y-monaco',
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
                name: 'shared-core',
                test: /[\\/]node_modules[\\/]clsx[\\/]|[\\/]shared[\\/](config|constants|errors|flags|logging|types|utils|when|crypto|metrics|stores)[\\/]|[\\/]src[\\/](shared|context|hooks|constants|registries|examples|types)[\\/]|[\\/]src[\\/]services[\\/](auth|config|errors|flags|logging|settings|shell|storage|telemetry|verification|vfs|stores|ai|execution|navigation|project-repository)|[\\/]src[\\/]components[\\/](shell|editor)[\\/]|[\\/]src[\\/]components[\\/]navigation[\\/]StatusBar\.tsx$/,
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
