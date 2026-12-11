/// <reference types="vite/client" />

declare module '*.css' {
  const content: Record<string, string>;
  export default content;
}

declare module 'lucide-react/dist/esm/icons/*' {
  import type { LucideProps } from 'lucide-react';
  import type { ForwardRefExoticComponent, RefAttributes } from 'react';
  const Component: ForwardRefExoticComponent<LucideProps & RefAttributes<SVGSVGElement>>;
  export default Component;
}

interface ImportMetaEnv {
  readonly VITE_PYODIDE_INDEX_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
