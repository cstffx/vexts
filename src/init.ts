import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execSync } from 'node:child_process';

/** Respuestas del asistente `init`. */
export interface InitAnswers {
    appName: string;
    namespace: string;
    description: string;
    port: number;
    version: string;
    author: string;
}

export interface InitResult {
    /** Archivos escritos (rutas relativas a la raíz). */
    created: string[];
    /** Archivos existentes copiados a `.bak` antes de sobrescribirlos. */
    backedUp: string[];
}

export const DEFAULT_ANSWERS: InitAnswers = {
    appName: 'MyApp', namespace: 'myapp', description: '', port: 5173, version: '1.0.0', author: '',
};

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Devuelve la lista de errores de validación (vacía si todo es válido). */
export function validateAnswers(a: InitAnswers): string[] {
    const errors: string[] = [];
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(a.appName)) errors.push('El nombre de la aplicación debe ser alfanumérico y empezar por letra');
    if (!/^[a-z][a-z0-9]*$/.test(a.namespace)) errors.push('El namespace debe estar en minúsculas, sin espacios, y empezar por letra');
    if (!SEMVER.test(a.version)) errors.push('La versión debe ser semver (p. ej. 1.0.0)');
    if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65535) errors.push('El puerto debe ser un entero entre 1 y 65535');
    return errors;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Sustituye `${VARIABLE}` por su valor; una variable desconocida es un error (evita plantillas a medias). */
export function interpolate(template: string, vars: Record<string, string>): string {
    return template.replace(/\$\{([A-Z_]+)\}/g, (_, key: string) => {
        if (!(key in vars)) throw new Error(`Variable de plantilla desconocida: ${key}`);
        return vars[key];
    });
}

export function templateVars(a: InitAnswers): Record<string, string> {
    return {
        APP_NAME: capitalize(a.appName),
        NAMESPACE: a.namespace,
        NAMESPACE_CAPS: capitalize(a.namespace),
        DESCRIPTION: a.description,
        AUTHOR: a.author,
        VERSION: a.version,
        PORT: String(a.port),
    };
}

/** Versiones de las dependencias que `init` añade a `package.json` (las ya declaradas por el usuario no se tocan). */
export const DEPENDENCIES: Record<string, string> = {
    '@sencha/ext-core': '7.0.0',
    '@sencha/ext-modern': '7.0.0',
    '@sencha/ext-modern-theme-neptune': '7.0.0',
    '@sencha/ext-modern-treegrid': '7.0.0',
};
/** Versión de vext que se declara en el proyecto: la de este mismo paquete (`../package.json` desde `src/` y desde `dist/`). */
function ownVersionRange(): string {
    try {
        const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        return `^${pkg.version}`;
    } catch {
        return '^1.0.0';
    }
}
export const DEV_DEPENDENCIES: Record<string, string> = {
    vite: '^5.0.0',
    'sass-embedded': '^1.107.1',
};

const TEMPLATES: Record<string, string> = {
    'index.html': `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>\${APP_NAME}</title>
    <style>html, body { margin: 0; height: 100%; }</style>
</head>
<body>
    <script type="module" src="/src/main.js"></script>
</body>
</html>
`,
    'vite.config.js': `import {defineConfig} from 'vite';
import vext from 'vext';

export default defineConfig({
    plugins: [vext()],

    build: {
        rollupOptions: {
            output: {
                manualChunks: {'extjs-bundle': ['virtual:extjs']},
            },
        },
        chunkSizeWarningLimit: 3000,
    },
});
`,
    'src/app/Application.js': `Ext.define('\${NAMESPACE_CAPS}.Application', {
    extend: 'Ext.app.Application',

    name: '\${NAMESPACE_CAPS}',

    mainView: '\${NAMESPACE_CAPS}.view.main.Main'
});
`,
    'src/app/view/main/Main.js': `Ext.define('\${NAMESPACE_CAPS}.view.main.Main', {
    extend: 'Ext.Panel',
    alias: 'widget.\${NAMESPACE}-main',

    requires: ['\${NAMESPACE_CAPS}.view.main.MainController', '\${NAMESPACE_CAPS}.view.main.MainModel'],

    controller: 'main',
    viewModel: {type: 'main'},

    cls: '\${NAMESPACE}-main',
    title: '\${APP_NAME}',
    padding: 20,
    bind: {html: '{greeting}'}
});
`,
    'src/app/view/main/MainModel.js': `Ext.define('\${NAMESPACE_CAPS}.view.main.MainModel', {
    extend: 'Ext.app.ViewModel',
    alias: 'viewmodel.main',

    data: {
        greeting: '¡Hola desde \${APP_NAME}!'
    }
});
`,
    'src/app/view/main/MainController.js': `Ext.define('\${NAMESPACE_CAPS}.view.main.MainController', {
    extend: 'Ext.app.ViewController',
    alias: 'controller.main'
});
`,
    // Estilos (opción `styles` del plugin): contrato de Sencha Cmd. `src` va bajo el namespace de la app: `Tienda/view/main/Main.scss` ↔ `Tienda.view.main.Main`.
    'sass/etc/all.scss': `// Único fichero de \`etc\` que se compila: importa desde aquí mixins, funciones y otros parciales.
// Va después de los \`etc\` de los paquetes del framework.
`,
    'sass/var/all.scss': `// Variables globales del tema; la app va la última y su valor gana. Ejemplo:
// $base-color: #2a6f97;
`,
    'sass/src/\${NAMESPACE_CAPS}/view/main/Main.scss': `// Solo entra si la clase \${NAMESPACE_CAPS}.view.main.Main está definida en src/.
.\${NAMESPACE}-main {
    font-size: 1.1em;
}
`,
    'src/app/model/.gitkeep': '',
    'src/app/store/.gitkeep': '',
    'src/app/util/.gitkeep': '',
    'src/main.js': `import Ext from 'virtual:extjs';

// Las clases de la app se cargan por import, en orden de dependencia (no hay Ext.Loader dinámico).
import './app/view/main/MainModel.js';
import './app/view/main/MainController.js';
import './app/view/main/Main.js';
import './app/Application.js';

Ext.application({
    name: '\${NAMESPACE_CAPS}',
    extend: '\${NAMESPACE_CAPS}.Application'
});
`,
};

/** Archivos que genera `init`, con las variables ya interpoladas (ruta relativa → contenido). */
export function buildFiles(a: InitAnswers): Map<string, string> {
    const vars = templateVars(a);
    return new Map(Object.entries(TEMPLATES).map(([rel, src]) => [interpolate(rel, vars), interpolate(src, vars)]));
}

/** ¿Tiene código real (no solo comentarios o blancos)? */
function hasCode(src: string): boolean {
    return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').trim().length > 0;
}

/**
 * Escribe la estructura en `root`. Es idempotente: re-ejecutarla con las mismas respuestas deja los mismos archivos
 * (un archivo idéntico no se toca ni se respalda). Un archivo con código distinto se copia a `.bak` antes de reemplazarse.
 * Los archivos de `src/app/` existentes solo se sobrescriben con `overwrite`; sin él, se omiten.
 */
export function writeProject(root: string, a: InitAnswers, { overwrite = false } = {}): InitResult {
    const errors = validateAnswers(a);
    if (errors.length) throw new Error(errors.join('\n'));

    const result: InitResult = { created: [], backedUp: [] };
    for (const [rel, content] of buildFiles(a)) {
        const abs = path.join(root, rel);
        const exists = fs.existsSync(abs);
        if (exists) {
            const current = fs.readFileSync(abs, 'utf8');
            if (current === content) continue;
            const isMain = rel === 'src/main.js';
            if (!isMain && !overwrite) continue;
            if (hasCode(current)) {
                fs.copyFileSync(abs, abs + '.bak');
                result.backedUp.push(rel);
            }
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
        result.created.push(rel);
    }
    updatePackageJson(root, a);
    return result;
}

function updatePackageJson(root: string, a: InitAnswers): void {
    const file = path.join(root, 'package.json');
    const pkg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    pkg.name = a.namespace;
    pkg.type ??= 'module';
    pkg.version = a.version;
    if (a.description) pkg.description = a.description;
    if (a.author) pkg.author = a.author;
    pkg.dependencies = { ...DEPENDENCIES, ...pkg.dependencies };
    pkg.devDependencies = { vext: ownVersionRange(), ...DEV_DEPENDENCIES, ...pkg.devDependencies };
    pkg.scripts = { ...pkg.scripts, dev: `vite --port ${a.port}`, build: 'vite build', preview: 'vite preview' };
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}

/** `true` si `src/app/` ya tiene contenido. */
export function appDirExists(root: string): boolean {
    const dir = path.join(root, 'src/app');
    return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
}

function gitAuthor(): string {
    try {
        return execSync('git config user.name', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '';
    }
}

export type Ask = (question: string, fallback: string) => Promise<string>;

/** Hace las preguntas hasta que las respuestas sean válidas. `ask` es inyectable para poder probarlo. */
export async function collectAnswers(ask: Ask, author = gitAuthor()): Promise<InitAnswers> {
    for (;;) {
        const appName = await ask('Nombre de la aplicación', DEFAULT_ANSWERS.appName);
        const namespace = await ask('Namespace (minúsculas, sin espacios)', appName.toLowerCase());
        const description = await ask('Descripción (opcional)', '');
        const port = Number(await ask('Puerto', String(DEFAULT_ANSWERS.port)));
        const version = await ask('Versión', DEFAULT_ANSWERS.version);
        const autor = await ask('Autor', author);
        const answers: InitAnswers = { appName, namespace, description, port, version, author: autor };
        const errors = validateAnswers(answers);
        if (!errors.length) return answers;
        console.error(errors.map((e) => `  ✗ ${e}`).join('\n') + '\nVuelve a intentarlo.\n');
    }
}

/** Flujo interactivo completo sobre `root`. Devuelve `null` si el usuario cancela la sobrescritura. */
export async function runInit(root: string, ask: Ask): Promise<InitResult | null> {
    const answers = await collectAnswers(ask);
    let overwrite = false;
    if (appDirExists(root)) {
        overwrite = /^(s|si|sí|y|yes)$/i.test(await ask('src/app/ ya existe. ¿Sobrescribir?', 'n'));
        if (!overwrite) return null;
    }
    return writeProject(root, answers, { overwrite });
}

/** Punto de entrada del CLI (`vext init`). */
export async function main(root = process.cwd()): Promise<void> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
    // Iterador de líneas: con stdin por pipe, `rl.question` pierde las líneas que llegan antes de preguntar.
    const lines = rl[Symbol.asyncIterator]();
    const ask: Ask = async (q, fallback) => {
        process.stdout.write(fallback ? `${q} (${fallback}): ` : `${q}: `);
        const { value, done } = await lines.next();
        return (done ? '' : String(value).trim()) || fallback;
    };
    try {
        const result = await runInit(root, ask);
        if (!result) return void console.log('Cancelado: no se modificó nada.');
        for (const f of result.created) console.log(`  + ${f}`);
        for (const f of result.backedUp) console.log(`  ↺ ${f}.bak`);
        console.log('\nListo. Ejecuta `bun install && bun run dev`.');
        console.log('Los estilos (sass/) se compilan solos: el tema neptune y sass-embedded ya están en package.json.');
    } finally {
        rl.close();
    }
}
