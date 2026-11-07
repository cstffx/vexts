import { parse } from 'acorn';
import * as walk from 'acorn-walk';

/**
 * `this.callParent()` / `this.callSuper()` localizan el método que los invoca con `Function.caller`. El código de `src/` es un
 * módulo ES (estricto) y en una función estricta `caller` vale `null`, así que fallan con «Cannot read properties of null».
 *
 * Ext guarda `$owner`, `$name` y `$previous` en el propio objeto función del método (`class/Base.js`), de modo que basta con darle
 * nombre a la función y referirse a ella sin `caller`:
 *
 *     constructor: function (cfg) { this.callParent(arguments); }
 *  →  constructor: function __vextSuper1(cfg) { (__vextSuper1.$previous || __vextSuper1.$owner.superclass[__vextSuper1.$name]).apply(this, arguments); }
 *
 * Misma lógica que el SDK; `callSuper` omite `$previous`.
 */
const SUPER_CALL = /\bcall(Parent|Super)\b/;

interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface SuperCallsResult {
  code: string;
  /** Llamadas que no se pudieron reescribir (siguen fallando en runtime); texto listo para avisar. */
  warnings: string[];
}

/** Reescribe las llamadas a `callParent`/`callSuper`; `null` si el código no tiene ninguna. */
export function rewriteSuperCalls(code: string, file = ''): SuperCallsResult | null {
  if (!SUPER_CALL.test(code)) return null;

  let ast: any;
  try {
    ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  } catch {
    return null; // Vite informará del error de sintaxis con su propio mensaje.
  }

  const edits: Edit[] = [];
  const warnings: string[] = [];
  const names = new Map<any, string>();

  const warn = (node: any, why: string): void => {
    warnings.push(`${file}:${node.loc.start.line} this.${node.callee.property.name}() sin reescribir: ${why}`);
  };

  walk.ancestor(ast, {
    CallExpression(node: any, _state: unknown, ancestors: any[]) {
      const callee = node.callee;
      if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'ThisExpression') return;
      const method = callee.property.name;
      if (method !== 'callParent' && method !== 'callSuper') return;

      // `this` es el de la función no-flecha más cercana (las flechas lo heredan).
      let i = ancestors.length - 2;
      while (i >= 0 && !(ancestors[i].type === 'FunctionExpression' || ancestors[i].type === 'FunctionDeclaration')) i--;
      const fn = ancestors[i];
      const prop = ancestors[i - 1];
      if (!fn || fn.type !== 'FunctionExpression' || prop?.type !== 'Property' || prop.value !== fn) {
        return warn(node, 'no está dentro de un método de un objeto literal (Ext.define)');
      }
      if (fn.async || fn.generator || prop.computed || prop.kind !== 'init') {
        return warn(node, 'el método es async, generador, get/set o de clave calculada');
      }

      let name: string = names.get(fn) ?? '';
      if (!name) {
        if (fn.id) {
          name = fn.id.name as string;
        } else {
          name = `__vextSuper${names.size + 1}`;
          if (prop.method) {
            // `foo(a) {…}` → `foo: function __vextSuper1(a) {…}`
            edits.push({ start: prop.start, end: fn.start, text: `${code.slice(prop.start, fn.start)}: function ${name}` });
          } else {
            const at = fn.start + 'function'.length;
            edits.push({ start: at, end: at, text: ` ${name}` });
          }
        }
        names.set(fn, name);
      }

      const target = method === 'callParent' ? `(${name}.$previous || ${name}.$owner.superclass[${name}.$name])` : `${name}.$owner.superclass[${name}.$name]`;
      const arg = node.arguments[0];
      const args = arg ? code.slice(arg.start, arg.end) : '[]';
      edits.push({ start: node.start, end: node.end, text: `${target}.apply(this, ${args} || [])` });
    },
  });

  if (edits.length === 0) return warnings.length ? { code, warnings } : null;

  // De atrás hacia delante, para que las posiciones de las ediciones pendientes sigan siendo válidas.
  let out = code;
  for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return { code: out, warnings };
}
