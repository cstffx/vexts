import fs from 'fs';
import path from 'path';
import { parse } from 'acorn';
import * as walk from 'acorn-walk';
import { resolveXtype } from './xtype-detection.ts';
import { sourceOf, type ParseResult } from './parser.ts';

export interface SourceAnalysis {
  /** Clases del SDK (y de la propia app) que el código referencia. */
  classes: string[];
  /** xtypes usados que ninguna clase define; el build debe fallar si hay alguno. */
  unmappedXtypes: Set<string>;
}

export interface AnalysisContext {
  xtypeToClass?: Map<string, string>;
  /** alias completo (`layout.vbox`, `plugin.gridfilters`) → clase que lo define. */
  aliasToClass?: Map<string, string>;
}

/** Propiedad de configuración → prefijo de alias con que Ext resuelve su valor por tipo. */
const ALIAS_PREFIX_BY_CONFIG = new Map<string, string>([
  ['ptype', 'plugin'],
  ['plugins', 'plugin'],
  ['ftype', 'feature'],
  ['layout', 'layout'],
  ['proxy', 'proxy'],
  ['reader', 'reader'],
  ['writer', 'writer'],
  ['store', 'store'],
  ['viewModel', 'viewmodel'],
  ['controller', 'controller'],
]);

const keyNameOf = (prop: any): string | undefined => prop.key?.name ?? prop.key?.value;
const isStringLiteral = (node: any): boolean => node?.type === 'Literal' && typeof node.value === 'string';

/** Cadenas literales de un valor: `'A'`, `['A', 'B']` o `{x: 'A', y: 'B'}` (valores). */
function literalStrings(node: any): string[] {
  if (isStringLiteral(node)) return [node.value];
  if (node?.type === 'ArrayExpression') return node.elements.flatMap(literalStrings);
  if (node?.type === 'ObjectExpression') return node.properties.flatMap((prop: any) => literalStrings(prop.value));
  return [];
}

/**
 * Tipos que nombra el valor de una propiedad de configuración por alias:
 * `layout: 'fit'`, `plugins: ['a']`, `store: {type: 'array'}`, `plugins: {gridfilters: true}`.
 */
function typeNamesOf(configKey: string, value: any): string[] {
  if (isStringLiteral(value)) return [value.value];
  if (value?.type === 'ArrayExpression') return value.elements.flatMap((el: any) => typeNamesOf(configKey, el));
  if (value?.type !== 'ObjectExpression') return [];

  const explicit = value.properties
    .filter((prop: any) => ['type', 'ptype'].includes(keyNameOf(prop) ?? '') && isStringLiteral(prop.value))
    .map((prop: any) => prop.value.value);
  if (explicit.length > 0 || configKey !== 'plugins') return explicit;

  // plugins: { gridfilters: true } → las claves son los tipos
  return value.properties.map(keyNameOf).filter((key: string | undefined): key is string => Boolean(key));
}

const isExtCall = (node: any, method: string): boolean =>
  node.callee.type === 'MemberExpression' &&
  node.callee.object?.name === 'Ext' &&
  node.callee.property?.name === method;

/**
 * Analiza código de aplicación y devuelve las clases que referencia.
 *
 * Detecta: `Ext.create`, `Ext.widget`, `Ext.require`/`syncRequire`, `Ext.define` (extend, requires, uses, mixins),
 * `xtype`, referencias por alias de tipo (`layout`, `plugins`/`ptype`, `ftype`, `proxy`, `reader`, `writer`,
 * `store`, `viewModel`, `controller`) e `import 'virtual:extjs/…'`.
 * Los valores no literales (variables, concatenaciones) no se pueden analizar y se ignoran.
 */
export function analyzeSource(sourceCode: string, context: AnalysisContext = {}): SourceAnalysis {
  const { xtypeToClass = new Map(), aliasToClass = new Map() } = context;
  const classes = new Set<string>();
  const unmappedXtypes = new Set<string>();

  const addXtype = (xtype: string): void => {
    const resolved = resolveXtype(xtype, xtypeToClass);
    if (resolved) classes.add(resolved);
    else unmappedXtypes.add(xtype);
  };

  const addAlias = (prefix: string, name: string): void => {
    const target = aliasToClass.get(`${prefix}.${name}`);
    if (target) classes.add(target);
  };

  try {
    const ast = parse(sourceCode, { ecmaVersion: 2020, sourceType: 'module' });

    walk.simple(ast, {
      CallExpression(node: any) {
        const firstArg = node.arguments[0];

        if (isExtCall(node, 'create') && isStringLiteral(firstArg)) {
          classes.add(firstArg.value);
        }

        if (isExtCall(node, 'widget') && isStringLiteral(firstArg)) {
          addXtype(firstArg.value);
        }

        if (isExtCall(node, 'require') || isExtCall(node, 'syncRequire')) {
          literalStrings(firstArg).forEach((name) => classes.add(name));
        }

        if (isExtCall(node, 'define') && isStringLiteral(firstArg)) {
          classes.add(firstArg.value);

          const config = node.arguments[1];
          if (config?.type !== 'ObjectExpression') return;
          for (const prop of config.properties) {
            const key = keyNameOf(prop);
            if (key === 'extend' || key === 'requires' || key === 'uses' || key === 'mixins') {
              literalStrings(prop.value).forEach((name) => classes.add(name));
            }
          }
        }
      },

      Property(node: any) {
        const key = keyNameOf(node);
        if (!key) return;

        if (key === 'xtype' && isStringLiteral(node.value)) {
          addXtype(node.value.value);
          return;
        }

        const prefix = ALIAS_PREFIX_BY_CONFIG.get(key);
        if (prefix) typeNamesOf(key, node.value).forEach((name) => addAlias(prefix, name));
      },

      ImportDeclaration(node: any) {
        if (node.source.value.startsWith('virtual:extjs/')) {
          classes.add(node.source.value.replace('virtual:extjs/', 'Ext.'));
        }
      },
    });
  } catch (e) {
    console.warn(`[analyzer] Error parseando código: ${(e as Error).message}`);
  }

  return { classes: Array.from(classes), unmappedXtypes };
}

/** Atajo de {@link analyzeSource} que devuelve solo las clases (el resultado es un array plano). */
export function extractUsedClasses(sourceCode: string, xtypeToClass: Map<string, string> = new Map()): string[] {
  return analyzeSource(sourceCode, { xtypeToClass }).classes;
}

/** Directorio del código de la aplicación, que decide qué clases del SDK sobreviven al tree-shaking. */
export const APP_SRC_DIR = path.resolve(process.cwd(), 'src');

/** Lista recursivamente los .js/.jsx de `srcDir` (ordenados). Vacío si el directorio no existe. */
export function listAppSourceFiles(srcDir: string): string[] {
  if (!fs.existsSync(srcDir)) return [];

  return fs
    .readdirSync(srcDir, { recursive: true, withFileTypes: false })
    .filter((item): item is string => typeof item === 'string' && /\.jsx?$/.test(item))
    .map((item) => path.join(srcDir, item))
    .sort();
}

/** Analiza todos los archivos de src/ y une las clases usadas y los xtypes sin mapear. */
export function analyzeAppDependencies(srcDir: string, context: AnalysisContext = {}): SourceAnalysis {
  const classes = new Set<string>();
  const unmappedXtypes = new Set<string>();

  if (!fs.existsSync(srcDir)) {
    console.warn(`[analyzer] No existe ${srcDir}`);
    return { classes: [], unmappedXtypes };
  }

  for (const filePath of listAppSourceFiles(srcDir)) {
    try {
      const analysis = analyzeSource(fs.readFileSync(filePath, 'utf8'), context);
      analysis.classes.forEach((name) => classes.add(name));
      analysis.unmappedXtypes.forEach((xtype) => unmappedXtypes.add(xtype));
    } catch (e) {
      console.warn(`[analyzer] Error leyendo ${filePath}: ${(e as Error).message}`);
    }
  }

  return { classes: Array.from(classes), unmappedXtypes };
}

/**
 * Asegura que si un override está incluido, su target también se incluye.
 */
export function ensureOverrideTargetsIncluded(
  neededClasses: Set<string>,
  overridesByTarget: Map<string, string[]>
): Set<string> {
  const result = new Set(neededClasses);

  for (const [target, overrides] of overridesByTarget) {
    for (const override of overrides) {
      if (result.has(override)) {
        result.add(target);
      }
    }
  }

  return result;
}

const XTYPE_REF_RE = /\bxtype\s*:\s*['"]([A-Za-z0-9_.-]+)['"]|['"]widget\.([A-Za-z0-9_.-]+)['"]/g;

/**
 * Cierre transitivo de xtypes referenciados dentro del propio SDK.
 * Las clases del SDK crean otras por xtype (p. ej. Ext.panel.Header → 'paneltitle') sin declararlas
 * en `requires`, así que el grafo de dependencias no las ve. Aquí se sigue cada clase incluida:
 * sus hardDeps y los xtypes/alias 'widget.*' que aparecen en su código fuente.
 * @param seeds clases ya marcadas como usadas
 * @param classNameToRecord registros de parseo (incluye `source` y `hardDeps`)
 * @param xtypeToClass mapa xtype -> className
 * @returns conjunto ampliado de clases necesarias
 */
export function collectSdkXtypeClosure(
  seeds: Set<string>,
  classNameToRecord: Map<string, ParseResult | null>,
  xtypeToClass: Map<string, string>
): Set<string> {
  const result = new Set<string>();
  const queue = [...seeds];

  while (queue.length > 0) {
    const className = queue.shift()!;
    if (result.has(className)) continue;
    result.add(className);

    const rec = classNameToRecord.get(className);
    if (!rec) continue;

    for (const dep of rec.hardDeps) {
      if (!result.has(dep)) queue.push(dep);
    }

    const source = sourceOf(rec);
    XTYPE_REF_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = XTYPE_REF_RE.exec(source)) !== null) {
      const xtype = match[1] || match[2];
      const target = xtypeToClass.get(xtype);
      if (target && !result.has(target)) queue.push(target);
    }
  }

  return result;
}
