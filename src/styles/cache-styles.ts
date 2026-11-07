// Fase 05: caché del CSS compilado. Misma carpeta que la del bundle JS; la clave es el hash del CONTENIDO de los ficheros
// Sass/JS de la entrada (no mtime), más las versiones del SDK y de Sass y las clases seleccionadas. `minify` y
// `sourcemap` se aplican después y no entran en la clave (igual que en el bundle JS).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export interface StylesCacheData {
    css: string;
    warnings: string[];
}

export function stylesCacheKey(parts: { files: string[]; extra: string[]; salt: string[] }): string {
    const h = crypto.createHash('sha1');
    for (const s of parts.salt) h.update(s + '\n');
    for (const f of parts.extra) h.update(f + '\n');
    for (const f of parts.files) {
        h.update(f + '\0');
        h.update(fs.readFileSync(f));
        h.update('\0');
    }
    return h.digest('hex');
}

const fileOf = (dir: string, key: string) => path.join(dir, `${key}-styles.json.gz`);

export function loadStylesCache(key: string, dir: string): StylesCacheData | null {
    try {
        return JSON.parse(zlib.gunzipSync(fs.readFileSync(fileOf(dir, key))).toString('utf8'));
    } catch {
        return null;
    }
}

export function saveStylesCache(key: string, data: StylesCacheData, dir: string): void {
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(fileOf(dir, key), zlib.gzipSync(JSON.stringify(data)));
    } catch (e) {
        console.warn(`[styles] No se pudo guardar la caché: ${(e as Error).message}`);
    }
}
