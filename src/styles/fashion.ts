// Fase 04 del plan de estilos: runtime compatible con las extensiones `.js` de Fashion que trae el SDK
// (`exports.init(runtime)` + `runtime.register({...})`). Los valores de Dart Sass se envuelven en objetos con la
// forma que esperan (`$isFashionList`, `items`, `unit`…) y se convierten de vuelta al devolverlos.
// Todo lo que no esté aquí lanza «API de Fashion no soportada» en lugar de fallar en silencio.

/** Subconjunto de la API de `sass` que usamos (la pasa quien compila, así vext no depende de `sass` en tiempo de carga). */
export interface SassApi {
    SassList: new (items: unknown[], opts?: { separator?: string | null; brackets?: boolean }) => any;
    SassMap: new (contents: Map<unknown, unknown>) => any;
    SassNumber: new (value: number, unit?: string) => any;
    SassString: new (text: string, opts?: { quotes?: boolean }) => any;
    SassBoolean: new (value: boolean) => any;
    SassColor: new (...args: any[]) => any;
    sassNull: unknown;
    sassTrue: unknown;
    sassFalse: unknown;
}

import { normName } from './scss-scan.ts';

// ---- Valores envueltos (forma de los objetos de Fashion) -------------------------------------------

/**
 * Base de los envoltorios: leer una propiedad que Fashion tendría y aquí no existe lanza «API de Fashion no soportada»
 * en vez de devolver `undefined`. Se dejan pasar los símbolos, `toJSON`, `then` y los flags `$isFashion*` (los tipos que no son leen `undefined`, como en Fashion).
 */
class Guarded {
    constructor() {
        return new Proxy(this, {
            get(t, p, r) {
                if (typeof p !== 'string' || p in t || p === 'toJSON' || p === 'then' || p.startsWith('$isFashion')) return Reflect.get(t, p, r);
                return unsupported(`${p} (propiedad de ${t.constructor.name})`);
            },
        });
    }
}

export class FNull extends Guarded {
    readonly $isFashionNull = true;
}
export class FBool extends Guarded {
    readonly $isFashionBoolean = true;
    constructor(readonly value: boolean) {
        super();
    }
}
export class FText extends Guarded {
    readonly $isFashionText = true;
    /** `''` = sin comillas (como `Fashion.Text(v, '')`). */
    constructor(readonly value: string, readonly quote: string = '') {
        super();
    }
}
export class FNumber extends Guarded {
    readonly $isFashionNumber = true;
    constructor(readonly value: number, readonly unit: string = '') {
        super();
    }
}
export class FColor extends Guarded {
    readonly $isFashionColor = true;
    constructor(readonly value: unknown) {
        super();
    }
}
export class FList extends Guarded {
    readonly $isFashionList = true;
    readonly items: unknown[];
    /** Con corchetes (`[1 2 3]`). */
    readonly bracketed: boolean;
    /** Separador indeterminado en Sass (lista vacía o de un elemento sin coma): al volver se reconstruye como tal. */
    readonly undecided: boolean;
    constructor(items: unknown[] = [], readonly separator: string = ',', bracketed = false, undecided = false) {
        super();
        this.bracketed = bracketed;
        this.undecided = undecided;
        this.items = [...items];
    }
}
export class FMap extends Guarded {
    readonly $isFashionMap = true;
    /** Lista plana `[k1, v1, k2, v2…]`, como en Fashion. */
    readonly items: unknown[];
    constructor(items?: unknown[] | null) {
        super();
        this.items = items ? [...items] : [];
    }
    put(key: unknown, value: unknown): this {
        for (let i = 0; i < this.items.length; i += 2) {
            if (sameKey(this.items[i], key)) {
                this.items[i + 1] = value;
                return this;
            }
        }
        this.items.push(key, value);
        return this;
    }
}

const sameKey = (a: unknown, b: unknown): boolean => {
    const x = unboxValue(a);
    const y = unboxValue(b);
    return x === y || (typeof x === 'object' && typeof y === 'object' && JSON.stringify(x) === JSON.stringify(y));
};

export function unboxValue(x: unknown): unknown {
    if (x instanceof FNull) return null;
    if (x instanceof FBool || x instanceof FText || x instanceof FNumber) return x.value;
    if (x instanceof FColor) return x.value;
    return x;
}

// ---- Conversión Sass ↔ envoltorios -------------------------------------------------------------------

const unitsOf = (n: any): string => {
    const num = [...n.numeratorUnits];
    const den = [...n.denominatorUnits];
    if (den.length) throw new Error(`[styles] API de Fashion no soportada: unidades compuestas (${num.join('*')}/${den.join('*')})`);
    if (num.length > 1) throw new Error(`[styles] API de Fashion no soportada: unidades compuestas (${num.join('*')})`);
    return num[0] ?? '';
};

/** Valor de Dart Sass → envoltorio de Fashion. */
export function toFashion(sass: SassApi, v: any): unknown {
    if (v === sass.sassNull || v == null) return new FNull();
    if (v instanceof sass.SassBoolean) return new FBool(v.value);
    if (v instanceof sass.SassString) return new FText(v.text, v.hasQuotes ? '"' : '');
    if (v instanceof sass.SassNumber) return new FNumber(v.value, unitsOf(v));
    if (v instanceof sass.SassColor) return new FColor(v);
    if (v instanceof sass.SassList) {
        const sep = v.separator === '/' ? '/' : v.separator === ' ' ? ' ' : ',';
        return new FList(v.asList.toArray().map((x: unknown) => toFashion(sass, x)), sep, !!v.hasBrackets, v.separator == null);
    }
    if (v instanceof sass.SassMap) {
        const flat: unknown[] = [];
        for (const [k, val] of v.contents) flat.push(toFashion(sass, k), toFashion(sass, val));
        return new FMap(flat);
    }
    throw new Error(`[styles] API de Fashion no soportada: tipo de valor ${v?.constructor?.name ?? typeof v}`);
}

/** Valor devuelto por una función JS (envoltorio o primitivo) → valor de Dart Sass. */
export function fromFashion(sass: SassApi, x: unknown): any {
    if (x === null || x === undefined) return sass.sassNull;
    if (x instanceof FNull) return sass.sassNull;
    if (x instanceof FBool) return x.value ? sass.sassTrue : sass.sassFalse;
    if (typeof x === 'boolean') return x ? sass.sassTrue : sass.sassFalse;
    if (x instanceof FText) return new sass.SassString(x.value, { quotes: x.quote !== '' });
    if (typeof x === 'string') return new sass.SassString(x, { quotes: false });
    if (x instanceof FNumber) return new sass.SassNumber(x.value, x.unit || undefined);
    if (typeof x === 'number') return new sass.SassNumber(x);
    if (x instanceof FColor) return x.value;
    if (x instanceof FList) return new sass.SassList(x.items.map((i) => fromFashion(sass, i)), { separator: x.undecided ? null : x.separator, brackets: x.bracketed });
    if (x instanceof FMap) {
        const contents = new Map<unknown, unknown>();
        for (let i = 0; i < x.items.length; i += 2) contents.set(fromFashion(sass, x.items[i]), fromFashion(sass, x.items[i + 1]));
        return new sass.SassMap(contents);
    }
    throw new Error('[styles] API de Fashion no soportada: valor devuelto de tipo ' + (x as object).constructor?.name);
}

// ---- Runtime (lo que recibe `init`) -------------------------------------------------------------------

/** Funciones que el SDK registra pero que vext no puede emular; llamarlas falla con el motivo. */
const UNSUPPORTED: Record<string, string> = {
    intersect_arguments:
        'inspecciona el ámbito del mixin llamador (runtime.context / _currentScope); no hay equivalente en Dart Sass (ver fase 05)',
};

export interface FashionFunction {
    name: string;
    arity: number;
    fn: (...args: unknown[]) => unknown;
}

/** Runtime con las mismas entradas que Fashion; cualquier otra propiedad lanza un error explícito. */
export class FashionRuntime {
    readonly functions = new Map<string, FashionFunction>();
    readonly Fashion: any = new Proxy(
        { List: FList, Map: FMap, Text: FText, Number: FNumber, Boolean: FBool, Null: FNull, Color: FColor },
        { get: (t, p) => (typeof p === 'string' && p in t ? (t as any)[p] : unsupported(`Fashion.${String(p)}`)) },
    );
    readonly runtime: any;

    constructor() {
        const self = this;
        this.runtime = new Proxy(
            {
                register(defs: Record<string, (...args: unknown[]) => unknown>) {
                    for (const [name, fn] of Object.entries(defs)) {
                        if (typeof fn !== 'function') throw new Error(`[styles] register(${name}): no es una función`);
                        self.functions.set(normName(name), { name, arity: fn.length, fn });
                    }
                },
                box: (x: unknown) => boxValue(x),
                unbox: (x: unknown) => unboxValue(x),
            } as Record<string, unknown>,
            { get: (t, p) => (typeof p === 'string' && p in t ? (t as any)[p] : unsupported(`runtime.${String(p)}`)) },
        );
    }

    /** Carga un módulo `.js` de extensión (`exports.init(runtime)`). */
    load(source: string, file: string): void {
        const exports: { init?: (runtime: unknown) => void } = {};
        try {
            new Function('exports', 'Fashion', 'runtime', source)(exports, this.Fashion, this.runtime);
        } catch (e) {
            if (String((e as Error).message).startsWith('[styles]')) throw e;
            throw new Error(`[styles] ${file}: el módulo no carga: ${(e as Error).message}`);
        }
        if (typeof exports.init !== 'function') throw new Error(`[styles] ${file}: falta exports.init(runtime)`);
        exports.init(this.runtime);
    }

    /** Funciones para Dart Sass: firma `nombre($a0: null, …)` según la aridad del JS. */
    sassFunctions(sass: SassApi): Record<string, (args: any[]) => any> {
        const out: Record<string, (args: any[]) => any> = {};
        for (const f of this.functions.values()) {
            if (f.name in UNSUPPORTED) {
                const msg = `[styles] API de Fashion no soportada: ${f.name}: ${UNSUPPORTED[f.name]}`;
                out[`${f.name}($args...)`] = () => {
                    throw new Error(msg);
                };
                continue;
            }
            const params = Array.from({ length: f.arity }, (_, i) => `$a${i}: null`).join(', ');
            out[`${f.name}(${params})`] = (args: any[]) =>
                fromFashion(sass, f.fn.apply(this.runtime, args.map((a) => toFashion(sass, a))));
        }
        return out;
    }
}

function boxValue(x: unknown): unknown {
    if (x === null || x === undefined) return new FNull();
    if (typeof x === 'boolean') return new FBool(x);
    if (typeof x === 'number') return new FNumber(x);
    if (typeof x === 'string') return new FText(x, '');
    return x;
}

function unsupported(what: string): never {
    throw new Error(`[styles] API de Fashion no soportada: ${what}`);
}

/**
 * Funciones de Fashion que Dart Sass no trae y que el SDK usa en `src`/`var` (no son de Compass).
 * Se escriben en SCSS para que acepten argumentos variables sin envoltorios.
 */
export const FASHION_PROLOGUE = `
@function is-null($value) { @return $value == null; }
@function compact($args...) {
    $result: ();
    @each $arg in $args {
        @if $arg != null and $arg != false { $result: append($result, $arg, comma); }
    }
    @return $result;
}
@function dynamic($value) { @return $value; }
`;
