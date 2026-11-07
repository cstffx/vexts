import { parse } from 'acorn';
import * as walk from 'acorn-walk';
import type { Node } from 'acorn';

export interface ExtDefineConfig {
  className: string;
  file: string;
  extend?: string;
  requires: string[];
  uses: string[];
  mixins: string[];
  alternateClassName: string[];
  override?: string;
  alias: string[];
  xtype?: string;
}

function astLiteralToJs(node: Node | undefined): any {
  if (!node) return undefined;

  if (node.type === 'Literal') {
    return (node as any).value;
  }

  if (node.type === 'ArrayExpression') {
    return (node as any).elements.map(astLiteralToJs).filter((v: any) => v !== undefined);
  }

  if (node.type === 'ObjectExpression') {
    const obj: Record<string, any> = {};
    for (const prop of (node as any).properties) {
      const key = prop.key?.name ?? prop.key?.value;
      if (key) {
        obj[key] = astLiteralToJs(prop.value);
      }
    }
    return Object.keys(obj).length > 0 ? obj : undefined;
  }

  return undefined;
}

const isExtMember = (expr: any, method: string): boolean =>
  expr?.type === 'CallExpression' &&
  expr.callee.type === 'MemberExpression' &&
  expr.callee.object?.name === 'Ext' &&
  expr.callee.property?.name === method;

/** Todos los `Ext.define(...)` de sentencias de nivel superior, en orden de aparición. */
function findTopLevelExtDefineCalls(ast: any): Node[] {
  return ast.body
    .filter((node: any) => node.type === 'ExpressionStatement' && isExtMember(node.expression, 'define'))
    .map((node: any) => node.expression);
}

/** Cadenas literales de un argumento: `'A'`, `['A', 'B']`. */
function literalClassNames(node: any): string[] {
  if (node?.type === 'Literal' && typeof node.value === 'string') return [node.value];
  if (node?.type === 'ArrayExpression') return node.elements.flatMap(literalClassNames);
  return [];
}

/** ¿Es una de las defines de nivel superior con nombre literal (las que ya se registran como clases)? */
function isTopLevelLiteralDefine(call: any, ast: any): boolean {
  return ast.body.some((node: any) => node.type === 'ExpressionStatement' && node.expression === call);
}

/**
 * Clases literales de cargas en runtime en cualquier punto del archivo: `Ext.require`/`Ext.syncRequire` y las
 * dependencias literales (extend, override, requires, mixins, uses) de `Ext.define` anidados o anónimos
 * (`Left: Ext.define(null, {extend: 'Ext.data.schema.Role'})`), que no son clases propias del grafo.
 */
/** Clase con nombre completo bajo `Ext.`, p. ej. `Ext.state.Builder` (último segmento en mayúscula inicial). */
const EXT_CLASS_REF = /^Ext\.(?:[a-z]\w*\.)*[A-Z]\w*$/;
/** Easings usados como clase por defecto de `Ext.factory(config, Ext.fx.easing.EaseOut)`: no se instancian con `new`. */
const EASING_REF = /^Ext\.fx\.easing\.[A-Z]\w*$/;

/** `a.b.c` → 'a.b.c' si la expresión es una cadena de miembros no computados sobre un identificador; si no, null. */
function dottedName(node: any): string | null {
  if (node.type === 'Identifier') return node.name;
  if (node.type !== 'MemberExpression' || node.computed || node.property?.type !== 'Identifier') return null;
  const base = dottedName(node.object);
  return base ? `${base}.${node.property.name}` : null;
}

function collectRuntimeRequires(ast: any): string[] {
  const names = new Set<string>();
  walk.simple(ast, {
    // El SDK usa clases en el cuerpo de métodos sin declararlas en `requires` (`new Ext.state.Builder()`,
    // `Ext.fx.easing.EaseOut`); sin esto el tree-shaking las descarta y falla en runtime.
    NewExpression(node: any) {
      const name = dottedName(node.callee);
      if (name && EXT_CLASS_REF.test(name)) names.add(name);
    },
    MemberExpression(node: any) {
      const name = dottedName(node);
      if (name && EASING_REF.test(name)) names.add(name);
    },
    CallExpression(node: any) {
      if (isExtMember(node, 'require') || isExtMember(node, 'syncRequire')) {
        literalClassNames(node.arguments[0]).forEach((name) => names.add(name));
      }
      if (isExtMember(node, 'define') && !isTopLevelLiteralDefine(node, ast)) {
        const config = node.arguments[1];
        if (config?.type !== 'ObjectExpression') return;
        for (const prop of config.properties) {
          const key = prop.key?.name ?? prop.key?.value;
          if (['extend', 'override', 'requires', 'mixins', 'uses'].includes(key)) {
            literalClassNames(prop.value).forEach((name) => names.add(name));
          }
        }
      }
    },
  });
  return [...names];
}

function findTopLevelReturnObject(fnNode: Node | undefined): Node | null {
  if (!fnNode) return null;

  if (fnNode.type === 'ArrowFunctionExpression' && (fnNode as any).body?.type === 'ObjectExpression') {
    return (fnNode as any).body;
  }

  if (!(fnNode as any).body || !(fnNode as any).body.body) return null;

  for (const stmt of (fnNode as any).body.body) {
    if (stmt.type === 'ReturnStatement' && stmt.argument?.type === 'ObjectExpression') {
      return stmt.argument;
    }
  }

  return null;
}

function extractObjectField(objNode: Node | undefined, key: string): any {
  if (!objNode || !(objNode as any).properties) return undefined;

  for (const prop of (objNode as any).properties) {
    const propKey = prop.key?.name ?? prop.key?.value;
    if (propKey === key) {
      return astLiteralToJs(prop.value);
    }
  }

  return undefined;
}

function normalizeDeps(value: any): string[] {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v: any) => typeof v === 'string');
  if (typeof value === 'object') {
    return Object.values(value).filter((v: any) => typeof v === 'string');
  }
  return [];
}

/** Convierte una llamada `Ext.define` en su config; null (con aviso) si no es analizable. */
function parseDefineCall(defineCall: any, filePath: string): ExtDefineConfig | null {
  const classNameNode = defineCall.arguments[0];
  if (classNameNode?.type !== 'Literal' || typeof classNameNode.value !== 'string') {
    console.warn(`[extjs-ast] Nombre de clase no es literal en ${filePath}`);
    return null;
  }

  const className = classNameNode.value;
  let configNode = defineCall.arguments[1];

  if (!configNode) {
    console.warn(`[extjs-ast] Ext.define sin config en ${filePath}`);
    return null;
  }

  if (configNode.type === 'FunctionExpression' || configNode.type === 'ArrowFunctionExpression') {
    const fnType = configNode.type === 'ArrowFunctionExpression' ? 'arrow function' : 'function';
    configNode = findTopLevelReturnObject(configNode);
    if (!configNode) {
      console.warn(
        `[extjs-ast] ${className} en ${filePath}: ${fnType} de factory no retorna ObjectExpression (se ignora)`
      );
      return null;
    }
  } else if (configNode.type !== 'ObjectExpression') {
    console.warn(
      `[extjs-ast] ${className} en ${filePath}: config debe ser Object o Function, es ${configNode.type || 'unknown'}`
    );
    return null;
  }

  // Un config `{}` es válido: `Ext.define('Ext.app.Util', {}, function () {...})` solo aporta el callback.

  return {
    className,
    file: filePath,
    extend: extractObjectField(configNode, 'extend') || undefined,
    requires: normalizeDeps(extractObjectField(configNode, 'requires')),
    uses: normalizeDeps(extractObjectField(configNode, 'uses')),
    mixins: normalizeDeps(extractObjectField(configNode, 'mixins')),
    alternateClassName: normalizeDeps(extractObjectField(configNode, 'alternateClassName')),
    override: extractObjectField(configNode, 'override') || undefined,
    alias: normalizeDeps(extractObjectField(configNode, 'alias')),
    xtype: extractObjectField(configNode, 'xtype') || undefined,
  };
}

export interface ParsedExtFile {
  /** Defines literales de nivel superior, en orden; el primero es el principal. */
  defines: ExtDefineConfig[];
  /** Clases literales de `Ext.require`/`Ext.syncRequire` (cargas en runtime, dependencias blandas). */
  runtimeRequires: string[];
}

/**
 * Parsea un archivo y extrae TODOS los `Ext.define` de nivel superior más los `Ext.require` literales.
 * Los defines no analizables (nombre dinámico, anidados) se avisan y se omiten.
 */
export function parseExtDefineFileAll(filePath: string, source: string): ParsedExtFile {
  let ast: any;
  try {
    ast = parse(source, { ecmaVersion: 2020, sourceType: 'script', locations: false });
  } catch (e) {
    console.warn(`[extjs-ast] Error parseando ${filePath}:`, (e as Error).message);
    return { defines: [], runtimeRequires: [] };
  }

  const defines = findTopLevelExtDefineCalls(ast)
    .map((call) => parseDefineCall(call, filePath))
    .filter((config): config is ExtDefineConfig => config !== null);

  return { defines, runtimeRequires: collectRuntimeRequires(ast) };
}

/** Atajo: solo el primer define de nivel superior (null si no hay o no es analizable). */
export function parseExtDefineFile(filePath: string, source: string): ExtDefineConfig | null {
  return parseExtDefineFileAll(filePath, source).defines[0] ?? null;
}
