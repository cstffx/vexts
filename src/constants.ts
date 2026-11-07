import path from 'path';

const PKG_SCOPE = '@sencha';

export const PACKAGES = {
  EXT_CORE: `${PKG_SCOPE}/ext-core`,
  EXT_MODERN: `${PKG_SCOPE}/ext-modern`,
  EXT_MODERN_TREEGRID: `${PKG_SCOPE}/ext-modern-treegrid`,
} as const;

export interface PackageRoots {
  src: string;
  overrides: string;
}

/** Todas las rutas que el plugin usa, derivadas de la raíz del proyecto (`config.root` de Vite). */
export interface ProjectPaths {
  root: string;
  packageRoots: {
    core: PackageRoots;
    modern: PackageRoots & { treegrid: string };
  };
  /** Directorios del SDK que el watcher debe vigilar (absolutos). */
  watchDirs: string[];
  /** Paquetes del SDK completos: un cambio en cualquiera de ellos invalida el bundle (absolutos). */
  moduleDirs: string[];
  cacheDir: string;
  /** Código de la aplicación, que decide qué clases del SDK sobreviven al tree-shaking. */
  appSrcDir: string;
}

export function resolveProjectPaths(root: string = process.cwd()): ProjectPaths {
  const absRoot = path.resolve(root);
  const pkg = (name: string, sub?: string): string => path.resolve(absRoot, 'node_modules', name, ...(sub ? [sub] : []));
  return {
    root: absRoot,
    packageRoots: {
      core: { src: pkg(PACKAGES.EXT_CORE, 'src'), overrides: pkg(PACKAGES.EXT_CORE, 'overrides') },
      modern: {
        src: pkg(PACKAGES.EXT_MODERN, 'src'),
        overrides: pkg(PACKAGES.EXT_MODERN, 'overrides'),
        treegrid: pkg(PACKAGES.EXT_MODERN_TREEGRID, 'src'),
      },
    },
    watchDirs: [
      pkg(PACKAGES.EXT_CORE, 'src'),
      pkg(PACKAGES.EXT_MODERN, 'src'),
      pkg(PACKAGES.EXT_MODERN_TREEGRID, 'src'),
      pkg(PACKAGES.EXT_CORE, 'overrides'),
      pkg(PACKAGES.EXT_MODERN, 'overrides'),
    ],
    moduleDirs: [pkg(PACKAGES.EXT_CORE), pkg(PACKAGES.EXT_MODERN), pkg(PACKAGES.EXT_MODERN_TREEGRID)],
    cacheDir: path.resolve(absRoot, 'node_modules/.cache/vite-plugin-extjs'),
    appSrcDir: path.resolve(absRoot, 'src'),
  };
}

/** Rutas para `process.cwd()` al importar el módulo: valor por defecto de quien no recibe una raíz explícita. */
const CWD_PATHS = resolveProjectPaths();
export const PACKAGE_ROOTS = CWD_PATHS.packageRoots;
export const CACHE_DIR = CWD_PATHS.cacheDir;

export function isSenchaCoreFile(filePath: string): boolean {
  return (
    filePath.includes(`${PACKAGES.EXT_CORE}/src`) ||
    filePath.includes(`${PACKAGES.EXT_MODERN}/src`) ||
    filePath.includes(`${PACKAGES.EXT_MODERN_TREEGRID}/src`)
  );
}
