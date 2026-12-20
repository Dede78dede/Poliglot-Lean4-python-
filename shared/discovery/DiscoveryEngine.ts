import type {
  DiscoveryEcosystem,
  DiscoverySearchResult,
  PackageMetadata,
  ToolchainCompatibilityReport,
} from '../types/discovery';
import { evaluateLeanCompatibility, STUDIO_LEAN_DEFAULT_VERSION } from './LeanDependencyResolver';
import { evaluatePythonCompatibility } from './PythonDependencyResolver';
import { API_ENDPOINTS } from '../config/api-endpoints';

/**
 * Slim client-side curated index; full multi-file scaffolds are served via GET /api/v1/discovery/curated & /search.
 */
export const CURATED_PACKAGES: readonly PackageMetadata[] = [
  {
    id: 'mathlib4-topology-sample',
    name: 'mathlib4-topology-sample',
    description: 'Topologia di base e filtri: punti di accumulazione, aperti e chiusi in Lean 4.',
    author: 'leanprover-community',
    repositoryUrl: 'https://github.com/leanprover-community/mathlib4',
    stars: 1840,
    license: 'Apache-2.0',
    ecosystem: 'lean4',
    version: '4.8.0',
    tags: ['topology', 'mathlib', 'filters', 'analysis'],
    category: 'topology',
    toolchain: { leanVersion: 'v4.8.0', mathlibCommit: 'v4.8.0-rc1' },
    files: [
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0\n', language: 'text' },
      { path: 'TopologySample.lean', content: 'theorem union_empty_id : True := by trivial\n', language: 'lean4' },
    ],
  },
  {
    id: 'lean4-logic-foundations',
    name: 'lean4-logic-foundations',
    description: 'Logica proposizionale e predicativa con deduzione naturale pura in Lean 4.',
    author: 'leanprover',
    repositoryUrl: 'https://github.com/leanprover/lean4',
    stars: 5620,
    license: 'Apache-2.0',
    ecosystem: 'lean4',
    version: '4.8.0',
    tags: ['logic', 'foundations', 'first-order', 'deduction'],
    category: 'logic',
    toolchain: { leanVersion: 'v4.8.0' },
    files: [
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0\n', language: 'text' },
      { path: 'LogicFoundations.lean', content: 'theorem modus_ponens (P Q : Prop) (hP : P) (h : P → Q) : Q := h hP\n', language: 'lean4' },
    ],
  },
  {
    id: 'lean4-prime-number-future',
    name: 'lean4-prime-number-future',
    description: 'Teoria dei numeri e infinitudine dei numeri primi (Richiede Lean 4.13.0).',
    author: 'formal-math-lab',
    repositoryUrl: 'https://github.com/formal-math-lab/primes-413',
    stars: 420,
    license: 'MIT',
    ecosystem: 'lean4',
    version: '4.13.0',
    tags: ['number-theory', 'primes', 'future-toolchain'],
    category: 'number-theory',
    toolchain: { leanVersion: 'v4.13.0', mathlibCommit: 'nightly-2024-10-01' },
    files: [
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.13.0\n', language: 'text' },
      { path: 'Primes.lean', content: 'theorem nat_add_comm_demo (a b : Nat) : a + b = b + a := by omega\n', language: 'lean4' },
    ],
  },
  {
    id: 'lean4-algebra-monoids',
    name: 'lean4-algebra-monoids',
    description: 'Strutture algebriche: monoidi commutativi e omomorfismi di gruppo in Lean 4.',
    author: 'algebra-lean',
    repositoryUrl: 'https://github.com/algebra-lean/monoids',
    stars: 310,
    license: 'MIT',
    ecosystem: 'lean4',
    version: '4.8.0',
    tags: ['algebra', 'monoids', 'groups'],
    category: 'algebra',
    toolchain: { leanVersion: 'v4.8.0' },
    files: [
      { path: 'lean-toolchain', content: 'leanprover/lean4:v4.8.0\n', language: 'text' },
      { path: 'Monoids.lean', content: 'theorem id_monoid_hom : True := by trivial\n', language: 'lean4' },
    ],
  },
  {
    id: 'sympy-formal-geometry-cas',
    name: 'sympy-formal-geometry-cas',
    description: 'Calcolo simbolico, differenziazione e integrazione analitica con SymPy.',
    author: 'sympy',
    repositoryUrl: 'https://github.com/sympy/sympy',
    stars: 12400,
    license: 'BSD-3-Clause',
    ecosystem: 'python',
    version: '1.13.0',
    tags: ['cas', 'symbolic', 'calculus', 'geometry', 'sympy'],
    category: 'cas',
    toolchain: { pythonVersion: '>=3.11', purePython: true, pyodideCompatible: true },
    files: [
      { path: 'requirements.txt', content: 'sympy>=1.12\nmpmath>=1.3.0\n', language: 'text' },
      { path: 'main.py', content: 'import sympy as sp\nx = sp.Symbol("x")\nprint(sp.diff(sp.sin(x), x))\n', language: 'python' },
    ],
  },
  {
    id: 'z3-formal-smt-solver',
    name: 'z3-formal-smt-solver',
    description: 'Risolutore formale SMT e soddisfacibilità logica con Z3 Theorem Prover.',
    author: 'Z3Prover',
    repositoryUrl: 'https://github.com/Z3Prover/z3',
    stars: 9800,
    license: 'MIT',
    ecosystem: 'python',
    version: '4.13.0',
    tags: ['smt', 'sat', 'solver', 'formal-verification', 'z3'],
    category: 'smt',
    toolchain: { pythonVersion: '>=3.11', purePython: false, pyodideCompatible: true },
    files: [
      { path: 'requirements.txt', content: 'z3-solver>=4.12.0\n', language: 'text' },
      { path: 'main.py', content: 'from z3 import Solver, Int, sat\ns = Solver()\nx = Int("x")\ns.add(x > 2)\nprint(s.check() == sat)\n', language: 'python' },
    ],
  },
  {
    id: 'networkx-graph-theory',
    name: 'networkx-graph-theory',
    description: 'Algoritmi di teoria dei grafi: percorsi minimi, flusso massimo e connettività.',
    author: 'networkx',
    repositoryUrl: 'https://github.com/networkx/networkx',
    stars: 14200,
    license: 'BSD-3-Clause',
    ecosystem: 'python',
    version: '3.3',
    tags: ['graphs', 'algorithms', 'dijkstra', 'networkx'],
    category: 'algorithms',
    toolchain: { pythonVersion: '>=3.11', purePython: true, pyodideCompatible: true },
    files: [
      { path: 'requirements.txt', content: 'networkx>=3.2\n', language: 'text' },
      { path: 'main.py', content: 'import networkx as nx\nG = nx.Graph()\nG.add_edge("A", "B", weight=4)\nprint(G.number_of_nodes())\n', language: 'python' },
    ],
  },
  {
    id: 'pydantic-core-wasm-sample',
    name: 'pydantic-core-wasm-sample',
    description: 'Validazione ad alte prestazioni con pydantic-core compilato per pyemscripten_2026_0_wasm32.',
    author: 'pydantic',
    repositoryUrl: 'https://github.com/pydantic/pydantic-core',
    stars: 5400,
    license: 'MIT',
    ecosystem: 'python',
    version: '2.27.2',
    tags: ['validation', 'rust', 'wasm', 'pep783', 'pydantic'],
    category: 'algorithms',
    toolchain: {
      pythonVersion: '>=3.14',
      purePython: false,
      pyodideCompatible: true,
      wasmTier: 'wheel-available',
      platformTag: 'pyemscripten_2026_0_wasm32',
      classificationExplanation: 'Ships native PEP 783 pyemscripten_2026_0_wasm32 wheel directly on PyPI.',
    },
    files: [
      { path: 'requirements.txt', content: 'pydantic_core>=2.27.0\n', language: 'text' },
      { path: 'main.py', content: 'from pydantic_core import SchemaValidator\nprint(SchemaValidator)\n', language: 'python' },
    ],
  },
  {
    id: 'pytorch-deep-neural-sim',
    name: 'pytorch-deep-neural-sim',
    description: 'Simulazione reti neurali profonde con PyTorch (Richiede backend CUDA nativo).',
    author: 'pytorch',
    repositoryUrl: 'https://github.com/pytorch/pytorch',
    stars: 87000,
    license: 'BSD-3-Clause',
    ecosystem: 'python',
    version: '2.3.0',
    tags: ['deep-learning', 'neural-networks', 'cuda', 'c-extension'],
    category: 'scientific',
    toolchain: {
      pythonVersion: '>=3.11',
      purePython: false,
      pyodideCompatible: false,
      wasmTier: 'incompatible',
      platformTag: 'incompatible',
      classificationExplanation: 'Heavy native C++/CUDA binaries and multi-GB shared libraries cannot run in browser WebAssembly.',
    },
    files: [
      { path: 'requirements.txt', content: 'torch>=2.2.0\ntorchvision>=0.17.0\n', language: 'text' },
      { path: 'main.py', content: 'import torch\nprint(torch.__version__)\n', language: 'python' },
    ],
  },
];

export class DiscoveryEngine {
  private readonly searchCache = new Map<string, { result: DiscoverySearchResult; expiresAt: number }>();
  private readonly cacheTtlMs = 10 * 60 * 1000; // 10 minutes

  /**
   * Evaluates project compatibility dynamically for a package
   */
  evaluatePackageCompatibility(
    pkg: PackageMetadata,
    currentLeanVersion: string = STUDIO_LEAN_DEFAULT_VERSION,
  ): ToolchainCompatibilityReport {
    const safeFiles = Array.isArray(pkg.files) ? pkg.files : [];
    if (pkg.ecosystem === 'lean4') {
      return evaluateLeanCompatibility(safeFiles, currentLeanVersion);
    }
    return evaluatePythonCompatibility(safeFiles);
  }

  /**
   * Searches repositories across curated collection with optional live proxy fallback
   */
  async search(
    query: string,
    ecosystem: DiscoveryEcosystem = 'all',
  ): Promise<DiscoverySearchResult> {
    const normalizedQuery = query.trim().toLowerCase();
    const cacheKey = `${ecosystem}:${normalizedQuery}`;

    const cached = this.searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    // 1. Try server live discovery proxy
    try {
      const url = API_ENDPOINTS.discovery.search(normalizedQuery, ecosystem);
      const res = await fetch(url);
      if (res.ok) {
        const raw = (await res.json()) as {
          packages?: readonly Partial<PackageMetadata & { summary?: string }>[];
          total?: number;
          source?: DiscoverySearchResult['source'];
          warning?: DiscoverySearchResult['warning'];
          resetAt?: string;
        };
        if (Array.isArray(raw.packages) && raw.packages.length > 0) {
          const normalizedPackages: PackageMetadata[] = raw.packages.map((p, index) => ({
            id: p.id ?? `${p.ecosystem ?? 'python'}-${p.name ?? 'pkg'}-${index}`,
            name: p.name ?? 'unknown-package',
            description: p.description ?? p.summary ?? 'External package metadata',
            author: p.author ?? 'community',
            repositoryUrl: p.repositoryUrl ?? '#',
            ...(p.homepageUrl !== undefined ? { homepageUrl: p.homepageUrl } : {}),
            stars: typeof p.stars === 'number' ? p.stars : 0,
            license: p.license ?? 'MIT',
            ecosystem: p.ecosystem === 'lean4' ? 'lean4' : 'python',
            version: p.version ?? '0.0.0',
            tags: Array.isArray(p.tags) ? p.tags : [],
            category: p.category ?? 'algorithms',
            toolchain: p.toolchain ?? {},
            files: Array.isArray(p.files) ? p.files : [],
          }));
          const normalized: DiscoverySearchResult = {
            packages: normalizedPackages,
            total: typeof raw.total === 'number' ? raw.total : normalizedPackages.length,
            source: raw.source ?? 'pypi',
            ...(raw.warning !== undefined ? { warning: raw.warning } : {}),
            ...(raw.resetAt !== undefined ? { resetAt: raw.resetAt } : {}),
          };
          this.searchCache.set(cacheKey, {
            result: normalized,
            expiresAt: Date.now() + this.cacheTtlMs,
          });
          return normalized;
        }
      }
    } catch {
      // Backend proxy unavailable or offline: fall back to curated library
    }

    // 2. Filter from curated package library
    const filtered = CURATED_PACKAGES.filter((pkg) => {
      if (ecosystem !== 'all' && pkg.ecosystem !== ecosystem) {
        return false;
      }
      if (!normalizedQuery) return true;

      const matchName = pkg.name.toLowerCase().includes(normalizedQuery);
      const matchDesc = pkg.description.toLowerCase().includes(normalizedQuery);
      const matchTag = pkg.tags.some((t) => t.toLowerCase().includes(normalizedQuery));
      const matchAuthor = pkg.author.toLowerCase().includes(normalizedQuery);
      return matchName || matchDesc || matchTag || matchAuthor;
    });

    const result: DiscoverySearchResult = {
      packages: filtered,
      total: filtered.length,
      source: 'curated-cache',
    };

    this.searchCache.set(cacheKey, {
      result,
      expiresAt: Date.now() + this.cacheTtlMs,
    });

    return result;
  }

  /**
   * Retrieves a single curated package by ID
   */
  getPackageById(id: string): PackageMetadata | undefined {
    return CURATED_PACKAGES.find((p) => p.id === id);
  }
}

export const discoveryEngine = new DiscoveryEngine();
