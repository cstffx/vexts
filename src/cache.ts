import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import {CACHE_DIR} from './constants.ts';

/**
 * Interfaz para datos cacheados del bundle
 */
export interface CacheData {
  orderedSources: Array<[string, string]>;
}

/**
 * Interfaz para metadatos de archivos
 */
interface FileMetadata {
  rel: string;
  mtime: number;
  size: number;
}


/**
 * Calcula hash SHA1 de metadatos de archivos para validar caché.
 */
function hashMetadata(fileMetadata: FileMetadata[], salt: string): string {
  const lines = fileMetadata
    .map(m => `${m.rel}:${m.mtime}:${m.size}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha1').update(`${salt}\n${lines}`).digest('hex');
}

/**
 * Recopila metadatos (mtime, size) de archivos para hashing.
 */
function collectMetadata(filePaths: string[], root: string): FileMetadata[] {
  const metadata: FileMetadata[] = [];
  for (const filePath of filePaths) {
    try {
      const stat = fs.statSync(filePath);
      metadata.push({
        rel: path.relative(root, filePath),
        mtime: stat.mtimeMs,
        size: stat.size,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[cache] No se pudo stat ${filePath}: ${msg}`);
    }
  }
  return metadata;
}

/**
 * Calcula hash SHA1 de una lista de archivos (ruta, mtime, tamaño).
 * `salt` incorpora al hash opciones que cambian el resultado sin tocar archivos.
 */
export function computeFilesHash(filePaths: string[], salt: string = '', root: string = process.cwd()): string {
  return hashMetadata(collectMetadata(filePaths, root), salt);
}

/**
 * Limpia el directorio de caché y su contenido recursivamente.
 */
export function clearCacheDir(cacheDir: string = CACHE_DIR): void {
  if (fs.existsSync(cacheDir)) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    console.log(`[cache] Caché limpiado: ${cacheDir}`);
  }
}

/**
 * Intenta cargar datos cacheados del bundle desde disk.
 * Descomprime con gzip y parsea JSON. Retorna null si no existe o está corrupto.
 *
 * @param cacheKey - hash SHA1 de archivos del SDK
 * @returns datos cacheados o null si no existen o están corruptos
 */
export function loadCache(cacheKey: string, cacheDir: string = CACHE_DIR): CacheData | null {
  if (!fs.existsSync(cacheDir)) {
    return null;
  }

  const cacheFile = path.join(cacheDir, `${cacheKey}-bundle.json.gz`);

  if (!fs.existsSync(cacheFile)) {
    return null;
  }

  try {
    const compressed = fs.readFileSync(cacheFile);
    const decompressed = zlib.gunzipSync(compressed);
    const data: CacheData = JSON.parse(decompressed.toString('utf8'));
    console.log(`[cache] ✓ Caché hit: ${cacheKey.slice(0, 8)}...`);
    return data;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[cache] Caché corrupto, regenerando: ${msg}`);
    return null;
  }
}

/**
 * Guarda datos del bundle en caché comprimido con gzip.
 * Crea el directorio de caché si no existe. Registra tamaño final.
 *
 * @param cacheKey - hash SHA1 de archivos del SDK
 * @param data - objeto a cachear (orderedSources)
 * @param cacheDir - directorio de caché (por defecto el del proyecto)
 */
export function saveCache(cacheKey: string, data: CacheData, cacheDir: string = CACHE_DIR): void {
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  const cacheFile = path.join(cacheDir, `${cacheKey}-bundle.json.gz`);

  try {
    const json = JSON.stringify(data);
    const compressed = zlib.gzipSync(json);
    fs.writeFileSync(cacheFile, compressed);
    const sizeKb = Math.round(compressed.length / 1024);
    console.log(`[cache] ✓ Caché guardado: ${cacheKey.slice(0, 8)}... (${sizeKb} KB)`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[cache] No se pudo guardar caché: ${msg}`);
  }
}
export { CACHE_DIR };
