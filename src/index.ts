import path from 'path';
import {buildExtjsBundle, resolveOptions, type BuildOptions, type StylesOptions} from './bundle.ts';
import {compileThemeStyles, detectStyles} from './styles/index.ts';
import {postprocessCss} from './styles/postprocess.ts';
import {resolveProjectPaths, type ProjectPaths} from './constants.ts';
import {SOURCEMAP_URL_VAR} from './phases/concatPhase.ts';
import {rewriteSuperCalls} from './super-calls.ts';
import type {HmrContext, ModuleNode, Plugin, ResolvedConfig, ViteDevServer} from 'vite';

const VIRTUAL_ID = 'virtual:extjs';
const RESOLVED_ID = '\0' + VIRTUAL_ID;
/** Estilos del tema: el sufijo `.css` hace que Vite lo trate como CSS (PostCSS, minificado, HMR y extracción en build). */
const CSS_VIRTUAL_ID = 'virtual:extjs.css';
const CSS_RESOLVED_ID = '\0' + CSS_VIRTUAL_ID;
/** Ruta (bajo `base`) con la que el servidor de desarrollo sirve el mapa del bundle. */
const DEV_MAP_PATH = '__extjs/virtual-extjs-bundle.js.map';

type PluginOptions = BuildOptions;
type LoadContext = {emitFile?: (file: {type: 'asset'; name: string; source: string}) => string; addWatchFile?: (id: string) => void};
type BuiltBundle = {code: string; sourceMap: string | null; classes?: string[]};

const APP_SOURCE_FILE = /\.jsx?$/;

/** `styles` como objeto de opciones, o `null` si los estilos están desactivados. */
function stylesConfig(styles: BuildOptions['styles']): StylesOptions | null {
    if (!styles) return null;
    return styles === true ? {} : styles;
}

const isInside = (roots: string[], file: string): boolean => roots.some((root) => path.resolve(file).startsWith(root));

/**
 * Plugin Vite para bundling de Ext JS.
 * Resuelve módulo virtual 'virtual:extjs' y lo reemplaza con bundle compilado.
 *
 * @param options - configuración del plugin
 * @returns Plugin de Vite
 */
export default function extjsPlugin(
    options: PluginOptions = {},
    /** Solo para tests: permite sustituir la construcción real del bundle. Vite no pasa este argumento. */
    build: typeof buildExtjsBundle = buildExtjsBundle
): Plugin {
    let resolved = resolveOptions(options);
    const {verbose, forceRebuildCache} = resolved;

    // Vite/chokidar entregan rutas absolutas: las raíces se comparan con separador final para no confundir `src` con `src2`.
    let paths: ProjectPaths = resolveProjectPaths(resolved.root);
    let sdkWatchRoots: string[] = [];
    let sdkModuleRoots: string[] = [];
    let appSrcRoots: string[] = [];
    const applyPaths = (next: ProjectPaths): void => {
        paths = next;
        sdkWatchRoots = next.watchDirs.map((dir) => dir + path.sep);
        sdkModuleRoots = next.moduleDirs.map((dir) => dir + path.sep);
        appSrcRoots = [next.appSrcDir + path.sep];
    };
    applyPaths(paths);

    /** La raíz del proyecto es la de Vite, salvo que el usuario haya fijado `root` en las opciones del plugin. */
    let isBuild = false;
    let base = '/';
    function configResolved(config: ResolvedConfig): void {
        isBuild = config.command === 'build';
        base = config.base;
        if (options.root !== undefined) return;
        resolved = {...resolved, root: config.root, styles: options.styles ?? detectStyles(config.root)};
        applyPaths(resolveProjectPaths(config.root));
    }

    let bundleCache: BuiltBundle | null = null;
    /** CSS ya compilado y retocado, con los ficheros que intervinieron (los que vigila el modo desarrollo). */
    let cssCache: {css: string; files: Set<string>} | null = null;
    /** Últimos ficheros de estilos conocidos; sobreviven a la invalidación para que un segundo guardado también se detecte. */
    let styleFiles = new Set<string>();
    let devServer: ViteDevServer | null = null;
    /** Sube en cada invalidación: una construcción que empezó antes no puede guardar su resultado (ya obsoleto). */
    let generation = 0;

    function invalidateBundle(): void {
        bundleCache = null;
        cssCache = null;
        generation++;
    }

    /**
     * Resuelve el ID virtual 'virtual:extjs' a su ID interno.
     */
    function resolveId(id: string): string | undefined {
        if (id === VIRTUAL_ID) return RESOLVED_ID;
        if (id === CSS_VIRTUAL_ID) return CSS_RESOLVED_ID;
        return undefined;
    }

    /** Construye el bundle (no usa la caché en memoria; el que la guarda es el llamador). */
    async function buildBundle(): Promise<{built: BuiltBundle; current: boolean}> {
        if (verbose) {
            console.log(
                forceRebuildCache
                    ? '[extjs-plugin] Forzando reconstrucción de caché...'
                    : '[extjs-plugin] Generando bundle...'
            );
        }
        const startedAt = generation;
        const built = await build(resolved);
        return {built, current: startedAt === generation};
    }

    /**
     * Carga el bundle compilado cuando se importa el módulo virtual.
     * Con estilos activos (y `inject` distinto de `false`) importa antes `virtual:extjs.css`.
     */
    async function load(this: LoadContext | void, id: string): Promise<string | undefined> {
        if (id === CSS_RESOLVED_ID) return loadCss.call(this);
        if (id !== RESOLVED_ID) return;

        let built = bundleCache;
        if (!built || forceRebuildCache) {
            const result = await buildBundle();
            // Si el SDK o la app cambiaron mientras se construía, se sirve pero no se guarda como válido.
            if (result.current) bundleCache = result.built;
            built = result.built;
        }

        const code = withSourceMapUrl(this, built);
        const styles = stylesConfig(resolved.styles);
        return styles && styles.inject !== false ? `import ${JSON.stringify(CSS_VIRTUAL_ID)};\n${code}` : code;
    }

    /**
     * CSS del tema para las clases que quedaron en el bundle. Se apoya en el bundle ya construido (el módulo JS se carga antes
     * que el CSS que importa); si no existe, lo construye.
     */
    async function loadCss(this: LoadContext | void): Promise<string> {
        const styles = stylesConfig(resolved.styles);
        if (!styles) throw new Error(`[extjs-plugin] "${CSS_VIRTUAL_ID}" requiere la opción styles (true o un objeto)`);

        if (!cssCache) {
            const startedAt = generation;
            let built = bundleCache;
            if (!built) {
                const result = await buildBundle();
                if (result.current) bundleCache = result.built;
                built = result.built;
            }
            const compiled = await compileThemeStyles({
                root: resolved.root,
                theme: styles.theme,
                packages: styles.packages,
                include: styles.include,
                sassDir: styles.sassDir,
                namespace: styles.namespace,
                appSrcDir: paths.appSrcDir,
                classes: resolved.treeShake ? (built.classes ?? null) : null,
                cacheDir: paths.cacheDir,
                verbose,
            });
            const {css, missing} = postprocessCss(compiled.css, {resourceDirs: compiled.resourceDirs, stripComments: resolved.stripComments});
            if (verbose) {
                console.log(`[styles] ${css.length} bytes de CSS${compiled.cached ? ' (caché)' : ''}; ${compiled.excluded.length} src omitidos; ${compiled.warnings.length} avisos de Sass`);
                for (const warning of compiled.warnings.slice(0, 3)) console.warn(`[styles] ${warning.split('\n')[0]}`);
                if (missing.length) console.warn(`[styles] ${missing.length} url() sin fichero en los recursos del tema: ${missing.slice(0, 5).join(', ')}`);
            }
            const entry = {css, files: new Set(compiled.files.map((file) => path.resolve(file)))};
            if (startedAt === generation) cssCache = entry;
            styleFiles = entry.files;
            watchStyleFiles(this, entry.files);
            return css;
        }

        watchStyleFiles(this, cssCache.files);
        return cssCache.css;
    }

    /** Pide a Vite/Rollup (y al watcher del servidor) que vigilen los `.scss`/`.js` de la compilación. */
    function watchStyleFiles(ctx: LoadContext | void, files: Set<string>): void {
        for (const file of files) ctx?.addWatchFile?.(file);
        if (devServer) {
            try {
                devServer.watcher.add([...files]);
            } catch {
                /* el watcher es opcional */
            }
        }
    }

    /**
     * Con mapa: en `build` lo emite como asset (el navegador solo lo pide con DevTools abiertos) y en `serve` lo sirve el middleware.
     * Declara la constante con la URL antes del módulo; sin mapa, devuelve el código tal cual.
     */
    function withSourceMapUrl(ctx: LoadContext | void, built: {code: string; sourceMap: string | null}): string {
        if (built.sourceMap === null) return built.code;
        let urlExpr: string;
        if (isBuild && ctx && ctx.emitFile) {
            const ref = ctx.emitFile({type: 'asset', name: 'extjs-bundle.js.map', source: built.sourceMap});
            urlExpr = `import.meta.ROLLUP_FILE_URL_${ref}`;
        } else {
            urlExpr = JSON.stringify(new URL(DEV_MAP_PATH, new URL(base, 'http://localhost')).pathname);
        }
        return `const ${SOURCEMAP_URL_VAR} = ${urlExpr};\n${built.code}`;
    }

    /**
     * Configura el servidor de desarrollo para observar cambios en archivos del SDK.
     */
    function configureServer(server: ViteDevServer): void {
        devServer = server;
        if (verbose) {
            console.log('[extjs-plugin] Servidor configurado');
            console.log('[extjs-plugin] Watch: node_modules/@sencha/ext-*');
        }

        for (const pattern of paths.watchDirs) {
            try {
                server.watcher.add(pattern);
            } catch (error) {
                if (verbose) {
                    console.warn(`[extjs-plugin] No se pudo agregar ${pattern} al watcher`);
                }
            }
        }

        if (resolved.sourcemap) {
            server.middlewares.use((req, res, next) => {
                const devMapUrl = new URL(DEV_MAP_PATH, new URL(base, 'http://localhost')).pathname;
                if (!bundleCache?.sourceMap || (req.url ?? '').split('?')[0] !== devMapUrl) return next();
                res.setHeader('Content-Type', 'application/json');
                res.end(bundleCache.sourceMap);
            });
        }

        const invalidateVirtualModule = (): void => {
            for (const id of [RESOLVED_ID, CSS_RESOLVED_ID]) {
                const mod = server.moduleGraph.getModuleById(id);
                if (mod) {
                    server.moduleGraph.invalidateModule(mod);
                }
            }
        };

        server.watcher.on('change', (filePath: string) => {
            if (!isInside(sdkWatchRoots, filePath)) return;

            if (verbose) {
                console.log(`[extjs-plugin] Archivo del SDK modificado: ${filePath}`);
                console.log(`[extjs-plugin] Invalidando caché...`);
            }

            invalidateBundle();
            invalidateVirtualModule();

            server.ws.send({type: 'full-reload'});
        });

        // `sass/` de la app: un fichero nuevo o borrado cambia qué entra en el CSS (los existentes los cubre handleHotUpdate).
        const appStyles = stylesConfig(resolved.styles);
        if (appStyles) {
            const sassRoot = path.resolve(resolved.root, appStyles.sassDir ?? 'sass') + path.sep;
            try {
                server.watcher.add(sassRoot);
            } catch {
                /* el watcher es opcional */
            }
            const onSassChange = (filePath: string): void => {
                if (!isInside([sassRoot], filePath) || !/\.(scss|js)$/.test(filePath)) return;
                if (verbose) console.log(`[extjs-plugin] sass/ de la app: ${filePath} añadido o borrado; se recompilarán los estilos`);
                cssCache = null;
                const mod = server.moduleGraph.getModuleById(CSS_RESOLVED_ID);
                if (mod) server.moduleGraph.invalidateModule(mod);
                server.ws.send({type: 'full-reload'});
            };
            server.watcher.on('add', onSassChange);
            server.watcher.on('unlink', onSassChange);
        }

        // Con tree-shaking, qué clases entran depende del código de la app: si cambia, el bundle en memoria
        // queda obsoleto. No se fuerza recarga (el HMR de la app sigue); el bundle nuevo llega en la próxima carga.
        if (resolved.treeShake) {
            const onAppSourceChange = (filePath: string): void => {
                if (!isInside(appSrcRoots, filePath) || !APP_SOURCE_FILE.test(filePath)) return;

                if (verbose) console.log(`[extjs-plugin] Código de la app modificado: ${filePath}; se regenerará el bundle`);
                invalidateBundle();
                invalidateVirtualModule();
            };
            for (const event of ['change', 'add', 'unlink']) {
                server.watcher.on(event, onAppSourceChange);
            }
        }
    }

    /**
     * Maneja actualizaciones en caliente (HMR): estilos (CSS sin recarga) y archivos del SDK.
     * Fuerza recarga completa si hay cambios en el SDK.
     */
    function handleHotUpdate(ctx: HmrContext): ModuleNode[] | undefined {
        // Un `.scss`/`.js` de estilos: se recompila (una sola vez, en la próxima carga) y el CSS se actualiza sin recargar la página.
        if (styleFiles.has(path.resolve(ctx.file))) {
            if (verbose) console.log(`[extjs-plugin] HMR: estilo modificado ${ctx.file}`);
            cssCache = null;
            const mod = ctx.server.moduleGraph.getModuleById(CSS_RESOLVED_ID);
            if (!mod) return [];
            ctx.server.moduleGraph.invalidateModule(mod);
            return [mod];
        }

        if (isInside(sdkModuleRoots, ctx.file)) {
            if (verbose) {
                console.log(`[extjs-plugin] HMR: archivo del SDK cambió, full reload`);
            }
            invalidateBundle();
            return [];
        }

        return undefined;
    }

    /**
     * `this.callParent()`/`this.callSuper()` en `src/` (módulos ES, estrictos) fallan porque Ext usa `Function.caller`:
     * se reescriben a una referencia explícita al método (ver `super-calls.ts`). Solo el código de la app, no el SDK.
     */
    function transform(code: string, id: string): {code: string; map: null} | undefined {
        const file = id.split('?')[0];
        if (!APP_SOURCE_FILE.test(file) || !isInside(appSrcRoots, file)) return undefined;
        const result = rewriteSuperCalls(code, path.relative(resolved.root, file));
        if (!result) return undefined;
        for (const warning of result.warnings) console.warn(`[extjs-plugin] ${warning}`);
        return result.code === code ? undefined : {code: result.code, map: null};
    }

    return {
        name: 'vite-plugin-extjs',
        // Antes que esbuild/Vite: así se ve el código original (las ediciones no cambian de línea).
        enforce: 'pre',
        configResolved,
        resolveId,
        load,
        transform,
        configureServer,
        handleHotUpdate,
    };
}
