import type {
  AllowedPlatformTag,
  WasmCompatibilityTier,
} from '../types/discovery';

export interface SnapshotEntry {
  readonly name: string;
  readonly tier: WasmCompatibilityTier;
  readonly platformTag: AllowedPlatformTag;
  readonly version: string;
  readonly description: string;
  readonly isWasmSupported: boolean;
  readonly requiresBuild: boolean;
  readonly explanation: string;
}

const GREEN_ITEMS = 'pydantic_core:2.27.2|pydantic-core:2.27.2|onnx:1.16.1|yaml-rs:0.5.2|imgui-bundle:1.3.0|rustworkx:0.15.1|ruff:0.5.2|tokenizers:0.19.1|safetensors:0.4.3|orjson-wasm:3.10.3|polars-wasm:1.0.0|tiktoken-wasm:0.7.0|cryptography-wasm:42.0.8|brotli-wasm:1.1.0|pyarrow-wasm:16.1.0'.split('|');
const BLUE_ITEMS = 'numpy:2.0.0|scipy:1.13.1|pandas:2.2.2|sympy:1.13.0|matplotlib:3.9.0|mpmath:1.3.0|networkx:3.3|pytest:8.2.2|z3-solver:4.13.0|scikit-learn:1.5.0|statsmodels:0.14.2|seaborn:0.13.2|shapely:2.0.4|pillow:10.3.0|regex:2024.5.15|jinja2:3.1.4|markupsafe:2.1.5|pyparsing:3.1.2|kiwisolver:1.4.5|fonttools:4.53.0|cycler:0.12.1|contourpy:1.2.1|coverage:7.5.3|bitarray:2.9.2|cramjam:2.8.3|msgpack:1.0.8|pyyaml:6.0.1|lxml:5.2.2|h5py:3.11.0'.split('|');
const PURPLE_ITEMS = 'distutils-stub:1.0.0|pyodide-http:0.2.1|micropip-stub:0.7.0'.split('|');
const YELLOW_BUILD_ITEMS = 'cffi:1.16.0|ujson:5.10.0|snappy:0.7.1|crc32c:2.3.post0|pyzmq:26.0.3|greenlet:3.0.3|gevent:24.2.1|twisted:24.3.0|bcrypt:4.1.3|argon2-cffi:23.1.0|psutil:5.9.8|netifaces:0.11.0|pycares:4.4.0|aiohttp-fast-parser:0.1.3'.split('|');
const YELLOW_INCOMPATIBLE_ITEMS = 'torch:2.3.1|pytorch:2.3.1|torchvision:0.18.1|torchaudio:2.3.1|tensorflow:2.16.1|tf-nightly:2.17.0.dev|cv2:4.10.0|opencv-python:4.10.0.84|opencv-python-headless:4.10.0.84|cuda:12.5.0|cuda-python:12.5.0|pycuda:2024.1|cupy:13.2.0|triton:2.3.1|onnxruntime-gpu:1.18.0|mpi4py:3.1.6|xgboost:2.0.3|lightgbm:4.3.0|catboost:1.2.5|polars:1.0.0|faiss:1.8.0|spacy:3.7.5'.split('|');
const CYAN_ITEMS = 'requests|urllib3|certifi|idna|chardet|packaging|typing-extensions|pydantic|six|pytz|dateutil|python-dateutil|click|rich|attrs|jsonschema|tomli|colorama|tqdm|black|flit|wheel|setuptools|pip|virtualenv|pluggy|iniconfig|pyasn1|rsa|cachetools|google-auth|starlette|fastapi|jinja2-cli|marshmallow|sqlalchemy|alembic|werkzeug|flask|boltons|more-itertools|decorator|wrapt|tabulate|openpyxl|xlrd|pytzdata|tzdata|importlib-metadata|zipp|dnspython|asn1crypto|cryptography-vectors|pycparser|async-timeout|yarl|multidict|aiosignal|frozenlist|aiohttp-retry|httpx|httpcore|h11|h2|hpack|hyperframe|sniffio|anyio|exceptiongroup|tenacity|backoff|retrying|fsspec|s3fs|gcsfs|adlfs|pyarrow-stubs|dask-expr|toolz|cloudpickle|joblib|threadpoolctl|blinker|itsdangerous|wtforms|flask-login|flask-cors|pydantic-settings|email-validator|authlib|pyjwt|jwcrypto|cffi-stubs|dataclasses-json|cattrs|dacite|glom|jsonpath-ng|jsonlines|ijson|xmltodict|defusedxml|html5lib|soupsieve|beautifulsoup4|bs4|feedparser|responses|freezegun|faker|factory-boy|pytest-mock|pytest-asyncio|pytest-cov|pytest-xdist|hypothesis|coverage-badge|flake8|pep8|pyflakes|pycodestyle|mccabe|mypy|mypy-extensions|pyright-stub|bandit|pylint|astroid|isort|autopep8|yapf|docutils|sphinx|myst-parser|recommonmark|mkdocs|mkdocs-material|livereload|watchdog-stub|dulwich|gitpython-stub|paramiko-stub|fabric-stub|invoke|nox|tox|poetry-core|hatchling|flit-core|setuptools-scm|editables|pathspec|calver|trove-classifiers|build|pip-tools|twine|keyring|secretstorage|jeepney|distlib|pipreqs|pipdeptree|deptry|pipenv|pipx|cookiecutter|copier|jinja2-time|binaryornot|arrow|pendulum|delorean|parsedatetime|isodate|python-dotenv|dynaconf|environs|decouple|hydra-core|omegaconf|antlr4-python3-runtime|loguru|structlog|coloredlogs|picologging|eliot|boltons-iterutils|funcy|toolz-curried|fn|returns|dry-python|expression|bidict|immutables|pyrsistent|frozendict|sortedcontainers|blist|treelib|anytree|scikit-fem-stubs|sympy-cas-stubs|mpmath-cas|networkx-algorithms|quaternion-stub|astropy-stubs|scikit-image-stubs|trimesh-stub|meshio-stub|vtk-stubs|pyvista-stubs|pvlib-python|windrose|cartopy-stubs|geopandas-stubs|fiona-stubs|rasterio-stubs|geopy|pyproj-stubs|contextily|osmnx-stubs|folium|branca|ipywidgets-stubs|traitlets|ipympl-stub|jupyter-core|nbformat|nbconvert-stubs|jupytext|papermill|scrapbook|nbclient|ipykernel-stubs|ipython-genutils|prompt-toolkit|wcwidth|parso|jedi|appnope|pexpect|ptyprocess|simplejson|orjson-stubs|ujson-stubs|rapidjson-stubs|msgspec-stubs|cbor2|ubjson|bson|pybase64|base58|base62|multihash|multibase|canonicaljson|jmespath|parse|wcmatch|glob2|fnmatch2|pathlib2|scandir|filelock|fasteners|portalocker|diskcache|cachelib|dogpile-cache|aiocache|redis-py-stubs|aioredis-stub|motor-stubs|asyncpg-stubs|aiomysql-stub|aiosqlite|databases|tortoise-orm|peewee|pony|sqlobject|sqlmodel|piccolo|prisma-client-py|geoalchemy2|sqlalchemy-utils|marshmallow-sqlalchemy|flask-sqlalchemy|strawberry-graphql|graphene|ariadne|tartiflette|apischema|typesystem|schematics|valideer|trafaret|cerberus|schema|voluptuous|colander|marshmallow-enum|marshmallow-oneofschema|apispec|flasgger|flask-restful|flask-restx|connexion|cheroot|waitress|python-multipart|websockets-client|wsproto|rfc3986|httpcore-stubs|asgi-lifespan|httptools-stub|uvloop-stub|hiredis-stub|pycurl-stub|aiofiles|aioshutil|aiodns|pycares-stubs|greenlet-stubs|geventhttpclient-stub|boto3-stubs|botocore-stubs|s3transfer-stubs|azure-core|azure-storage-blob|google-cloud-core|google-cloud-storage|google-api-python-client|oauth2client|google-auth-httplib2|google-auth-oauthlib|pyopenssl-stubs|service-identity|truststore|certifi-system-store|pip-check-reqs|pur|pip-upgrader|safety|pip-audit|pip-licenses|licensecheck|reuse|spdx-tools|cyclonedx-python-lib|bandit-sarif'.split('|');

type CompactRow = readonly [name: string, tier: WasmCompatibilityTier, platformTag: AllowedPlatformTag, version: string, isWasmSupported: boolean, requiresBuild: boolean, explanation: string];

function normalizePkgName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-').trim();
}

function makeRow(
  item: string,
  tier: WasmCompatibilityTier,
  platformTag: AllowedPlatformTag,
  isWasmSupported: boolean,
  requiresBuild: boolean,
  explanation: string,
): readonly [string, CompactRow] {
  const [rawName = '', version = 'latest'] = item.split(':');
  return [
    normalizePkgName(rawName),
    [rawName, tier, platformTag, version, isWasmSupported, requiresBuild, explanation],
  ];
}

export class LocalSnapshotRegistry {
  private readonly index: Map<string, CompactRow>;

  constructor() {
    const entries: [string, CompactRow][] = [];
    for (const item of GREEN_ITEMS) {
      entries.push([
        ...makeRow(item, 'wheel-available', 'pyemscripten_2026_0_wasm32', true, false, 'Ships native PEP 783 pyemscripten_2026_0_wasm32 wheel on PyPI.'),
      ]);
    }
    for (const item of BLUE_ITEMS) {
      entries.push([
        ...makeRow(item, 'pyodide-recipe', 'pure-python', true, false, 'Built via pyodide-recipes with WebAssembly optimization.'),
      ]);
    }
    for (const item of PURPLE_ITEMS) {
      entries.push([
        ...makeRow(item, 'recipe-patched-pure-python', 'pure-python', true, false, 'Pure Python patched by pyodide-recipes for browser execution.'),
      ]);
    }
    for (const name of CYAN_ITEMS) {
      entries.push([
        ...makeRow(name, 'pure-python', 'pure-python', true, false, 'Universal pure Python wheel (none-any.whl) compatible with Pyodide 314.'),
      ]);
    }
    for (const item of YELLOW_BUILD_ITEMS) {
      entries.push([
        ...makeRow(item, 'build-required', 'incompatible', false, true, 'No pre-built pyemscripten_2026_0 wheel; can be built via pyodide-build.'),
      ]);
    }
    for (const item of YELLOW_INCOMPATIBLE_ITEMS) {
      entries.push([
        ...makeRow(item, 'incompatible', 'incompatible', false, false, 'Native C/GPU/CUDA package unsupported in browser WebAssembly.'),
      ]);
    }
    this.index = new Map(entries);
  }

  public lookup(name: string): SnapshotEntry | null {
    const row = this.index.get(normalizePkgName(name));
    if (!row) return null;
    const [pkgName, tier, platformTag, version, isWasmSupported, requiresBuild, explanation] = row;
    return {
      name: pkgName,
      tier,
      platformTag,
      version,
      description: `${pkgName} (${explanation})`,
      isWasmSupported,
      requiresBuild,
      explanation,
    };
  }

  public getStats(): {
    readonly total: number;
    readonly green: number;
    readonly blue: number;
    readonly purple: number;
    readonly cyan: number;
    readonly yellow: number;
  } {
    const green = GREEN_ITEMS.length;
    const blue = BLUE_ITEMS.length;
    const purple = PURPLE_ITEMS.length;
    const cyan = CYAN_ITEMS.length;
    const yellow = YELLOW_BUILD_ITEMS.length + YELLOW_INCOMPATIBLE_ITEMS.length;
    return {
      total: green + blue + purple + cyan + yellow,
      green,
      blue,
      purple,
      cyan,
      yellow,
    };
  }
}

export const localSnapshotRegistry = new LocalSnapshotRegistry();
