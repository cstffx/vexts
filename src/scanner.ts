import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveProjectPaths, type ProjectPaths } from './constants.ts';

/** Boot files del plugin: viven junto al módulo (src/boot, o dist/boot al publicar), no en el proyecto del usuario. */
export const BOOT_DIR = fileURLToPath(new URL('./boot', import.meta.url));

/**
 * Interfaz para el resultado del escaneo del SDK
 */
export interface ScanResult {
  srcFiles: {
    core: string[];
    modern: string[];
    treegrid: string[];
  };
  overridesFiles: {
    core: string[];
    modern: string[];
  };
  pluginFiles: string[];
  allFiles: string[];
  packageRoots: ProjectPaths['packageRoots'];
}

/**
 * Camina recursivamente un directorio y retorna todos los archivos .js.
 */
function walkJsFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];

  const jsFiles: string[] = [];
  const items = fs.readdirSync(root, { recursive: true, withFileTypes: false });

  for (const item of items) {
    if (typeof item === 'string' && item.endsWith('.js')) {
      jsFiles.push(path.join(root, item));
    }
  }

  return jsFiles.sort();
}

/**
 * Escanea el SDK de Ext JS y retorna rutas de archivos organizados por categoría.
 * Incluye archivos del core, modern, treegrid, overrides y plugin.
 *
 * @returns objeto con arrays de rutas de archivos por categoría
 */
export function scanExtSDK(paths: ProjectPaths = resolveProjectPaths(), bootDir: string = BOOT_DIR): ScanResult {
  const PACKAGE_ROOTS = paths.packageRoots;
  const srcFiles = {
    core: walkJsFiles(PACKAGE_ROOTS.core.src),
    modern: walkJsFiles(PACKAGE_ROOTS.modern.src),
    treegrid: walkJsFiles(PACKAGE_ROOTS.modern.treegrid),
  };

  const overridesFiles = {
    core: walkJsFiles(PACKAGE_ROOTS.core.overrides),
    modern: walkJsFiles(PACKAGE_ROOTS.modern.overrides),
  };

  const pluginFiles = fs.existsSync(bootDir)
    ? fs.readdirSync(bootDir)
        .filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))
        .map(f => path.join(bootDir, f))
    : [];

  const allFiles = [
    ...srcFiles.core,
    ...srcFiles.modern,
    ...srcFiles.treegrid,
    ...overridesFiles.core,
    ...overridesFiles.modern,
    ...pluginFiles,
  ];

  return {
    srcFiles,
    overridesFiles,
    pluginFiles,
    allFiles,
    packageRoots: PACKAGE_ROOTS,
  };
}
