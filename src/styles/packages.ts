import fs from 'node:fs';
import path from 'node:path';

/** Paquete con estilos, listo para el compilador (rutas absolutas, solo las que existen). */
export interface StylePackage {
    /** `sencha.name` (p. ej. `theme-neptune`). */
    name: string;
    /** Nombre npm si viene de `node_modules` (p. ej. `@sencha/ext-modern-theme-neptune`). */
    npmName?: string;
    type: string;
    dir: string;
    /** Fichero `etc/all.scss`. */
    etc?: string;
    /** Directorio `sass/var`. */
    var?: string;
    /** Directorios (o ficheros) de `sass/src`. */
    src: string[];
    /** Directorios de recursos (fuentes, imágenes). */
    resources: string[];
    /** Extensiones `.js` de Fashion que viven en el directorio de `etc` (fase 04). */
    jsExtensions: string[];
}

export interface ResolveThemeOptions {
    root: string;
    /** `sencha.name` o nombre npm del tema. Si falta se deduce de `dependencies`. */
    theme?: string;
    /** Directorios (relativos a `root`) con paquetes locales, p. ej. `packages/local`. */
    packages?: string[];
}

interface RawPackage {
    name: string;
    npmName?: string;
    type: string;
    toolkit?: string;
    extend?: string;
    requires: string[];
    dir: string;
    sass: { etc?: string; var?: string; src?: string | string[] };
    resources: unknown[];
}

const SDK_SCOPE = '@sencha';

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

function readJson(file: string): Record<string, any> | null {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/** Expande `${package.dir}`; cualquier otra variable en una ruta de Sass es un error (no hay Cmd que la defina). */
function expand(value: string, dir: string, pkg: string): string {
    const out = value.replace(/\$\{package\.dir\}/g, dir);
    const rest = out.match(/\$\{[^}]+\}/);
    if (rest) throw new Error(`[styles] El paquete "${pkg}" usa la variable ${rest[0]} en una ruta de Sass; solo se admite \${package.dir}`);
    return path.normalize(out);
}

function readPackage(dir: string, npmName?: string): RawPackage | null {
    const json = readJson(path.join(dir, 'package.json'));
    if (!json) return null;
    // Los paquetes de Cmd 7 guardan los metadatos bajo `sencha`; los locales antiguos, en la raíz.
    const meta = isObject(json.sencha) ? json.sencha : typeof json.type === 'string' && typeof json.name === 'string' ? json : null;
    if (!meta || typeof meta.name !== 'string') return null;
    return {
        name: meta.name,
        npmName: typeof json.name === 'string' ? json.name : npmName,
        type: String(meta.type ?? 'code'),
        toolkit: meta.toolkit,
        extend: typeof meta.extend === 'string' ? meta.extend : undefined,
        requires: asArray<any>(meta.requires).map((r) => (isObject(r) ? String(r.name) : String(r))),
        dir,
        sass: isObject(meta.sass) ? meta.sass : {},
        resources: asArray(meta.resources),
    };
}

/**
 * Escanea `node_modules/@sencha/*` y los directorios de `packages` y lee los metadatos de Sencha.
 * Se indexa por `sencha.name`; un paquete local con el mismo nombre que uno del SDK lo sustituye.
 */
export function discoverPackages(root: string, extraDirs: string[] = []): Map<string, RawPackage> {
    const found = new Map<string, RawPackage>();
    const scope = path.join(root, 'node_modules', SDK_SCOPE);
    if (fs.existsSync(scope)) {
        for (const entry of fs.readdirSync(scope).sort()) {
            const pkg = readPackage(path.join(scope, entry), `${SDK_SCOPE}/${entry}`);
            if (pkg) found.set(pkg.name, pkg);
        }
    }
    for (const rel of extraDirs) {
        const base = path.resolve(root, rel);
        if (!fs.existsSync(base)) throw new Error(`[styles] El directorio de paquetes "${rel}" no existe (${base})`);
        for (const entry of fs.readdirSync(base).sort()) {
            const dir = path.join(base, entry);
            if (!fs.statSync(dir).isDirectory()) continue;
            const pkg = readPackage(dir);
            if (pkg) found.set(pkg.name, pkg);
        }
    }
    return found;
}

const isTheme = (p: RawPackage) => p.type === 'theme';
const label = (p: RawPackage) => (p.npmName && p.npmName !== p.name ? `${p.name} (${p.npmName})` : p.name);

function chooseTheme(root: string, packages: Map<string, RawPackage>, requested?: string): RawPackage {
    const themes = [...packages.values()].filter(isTheme);
    const available = () => themes.map(label).join(', ') || '(ninguno)';

    if (requested) {
        const hit = themes.find((t) => t.name === requested || t.npmName === requested);
        if (!hit) throw new Error(`[styles] El tema "${requested}" no existe. Temas disponibles: ${available()}`);
        return hit;
    }

    const pj = readJson(path.join(root, 'package.json')) ?? {};
    const deps = Object.keys({ ...pj.devDependencies, ...pj.dependencies });
    const declared = themes.filter((t) => t.npmName && deps.includes(t.npmName) && /-theme-/.test(t.npmName));
    if (declared.length === 1) return declared[0];
    if (declared.length === 0) throw new Error(`[styles] No hay tema: ninguna dependencia @sencha/*-theme-* en package.json. Indica la opción "theme". Temas disponibles: ${available()}`);
    throw new Error(`[styles] Hay varios temas en las dependencias (${declared.map(label).join(', ')}); indica cuál con la opción "theme"`);
}

function toStylePackage(p: RawPackage): StylePackage {
    const exists = (f: string) => fs.existsSync(f);
    const etc = p.sass.etc ? expand(p.sass.etc, p.dir, p.name) : undefined;
    const varDir = p.sass.var ? expand(p.sass.var, p.dir, p.name) : undefined;
    const src = asArray(p.sass.src).map((s) => expand(s, p.dir, p.name)).filter(exists);
    const resources = p.resources
        .map((r) => (typeof r === 'string' ? r : isObject(r) && typeof r.path === 'string' ? r.path : null))
        .filter((r): r is string => !!r)
        .map((r) => expand(r, p.dir, p.name))
        .filter(exists);
    const etcDir = etc ? path.dirname(etc) : undefined;
    return {
        name: p.name,
        npmName: p.npmName,
        type: p.type,
        dir: p.dir,
        etc: etc && exists(etc) ? etc : undefined,
        var: varDir && exists(varDir) ? varDir : undefined,
        src,
        resources,
        jsExtensions: etcDir && exists(etcDir) ? listJs(etcDir) : [],
    };
}

export function listJs(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listJs(full));
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

/**
 * Cadena ordenada de paquetes con estilos para un tema: `core` y el framework primero; después, en orden de dependencias,
 * lo que extiende (base → derivado, como `extend`) y lo que requiere cada paquete antes que él. Los paquetes sin
 * `etc`/`var`/`src` (p. ej. el toolkit `modern`) intervienen en el orden pero no aparecen en el resultado.
 */
export function resolveThemeChain(opts: ResolveThemeOptions): StylePackage[] {
    const packages = discoverPackages(opts.root, opts.packages);
    const theme = chooseTheme(opts.root, packages, opts.theme);
    if (theme.toolkit && theme.toolkit !== 'modern') {
        throw new Error(`[styles] El tema "${theme.name}" es del toolkit "${theme.toolkit}"; solo se admite "modern"`);
    }

    const ordered: RawPackage[] = [];
    const done = new Set<string>();
    const stack: string[] = [];

    const visit = (name: string, from: string, kind: 'extend' | 'requires') => {
        const pkg = packages.get(name);
        if (!pkg) {
            throw new Error(`[styles] "${from}" ${kind === 'extend' ? 'extiende' : 'requiere'} "${name}", que no está instalado ni en los paquetes locales`);
        }
        if (done.has(name)) return;
        const at = stack.indexOf(name);
        if (at !== -1) throw new Error(`[styles] Ciclo entre paquetes: ${[...stack.slice(at), name].join(' → ')}`);
        stack.push(name);
        if (pkg.extend) visit(pkg.extend, name, 'extend');
        for (const req of pkg.requires) visit(req, name, 'requires');
        stack.pop();
        done.add(name);
        ordered.push(pkg);
    };

    // El framework (`core`, luego el tipo `framework`) va siempre delante: sus etc definen `$prefix`, `file_join`, etc.
    const frameworkNames = ['core', ...[...packages.values()].filter((p) => p.type === 'framework').map((p) => p.name)];
    for (const name of frameworkNames) if (packages.has(name)) visit(name, 'framework', 'requires');
    visit(theme.name, '(raíz)', 'requires');

    return ordered.map(toStylePackage).filter((p) => p.etc || p.var || p.src.length);
}
