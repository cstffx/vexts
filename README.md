# vext

Vite plugin for ExtJS SDK bundling with override support.

## Features

- **Intelligent bundling**: Analyzes ExtJS SDK dependencies and only includes what's needed
- **Override support**: Seamless handling of custom ExtJS class overrides
- **Tree-shaking**: Removes unused ExtJS classes from the bundle
- **Pragma support**: Both native Sencha `@require` and custom `@pragma:require:/path` annotations
- **Built with TypeScript**: Full type safety and IDE support

## Installation

```bash
bun add -D vext
```

## Usage

```javascript
import vext from 'vext'

export default {
  plugins: [vext()]
}
```

## Configuration

```javascript
vext({
  verbose: false,        // Enable detailed logging
  strictCycles: false,   // Deprecated, no effect
  treeShake: true,       // Enable tree-shaking
  forceRebuildCache: false // Force cache rebuild
})
```

## Estilos (sustituto de Sencha Cmd)

vext compila con Dart Sass el tema del framework (y el `sass/` de la app) sin Cmd, Ruby ni Compass, y lo sirve como el módulo `virtual:extjs.css`.
Se **activa solo** si el proyecto tiene un tema modern resoluble y `sass-embedded` (recomendado, ~2× más rápido) o `sass` instalado (`bun add -d sass-embedded`); si falta alguno, queda desactivado sin error. `styles: false` lo apaga siempre; `true` u objeto lo fuerzan (y fallan con mensaje claro si falta algo).

```javascript
vext({
  styles: true,          // (por defecto, con tema y Sass) usa el único tema @sencha/*-theme-* de package.json
  // o bien:
  styles: {
    theme: 'theme-neptune',   // sencha.name o nombre npm del tema
    packages: [],             // directorios extra de paquetes locales (packages/local/…)
    include: [],              // clases cuyo `src` se compila aunque el bundle no las use
    inject: true,             // false: no importar el CSS desde virtual:extjs (importa virtual:extjs.css tú)
    sassDir: 'sass',          // sass/{etc,var,src} de la app (se ignora si no existe)
    namespace: undefined      // equivalente a sass.namespace de Cmd (por defecto, el prefijo más frecuente de src/)
  }
})
```

### Cómo funciona
- **Cadena de paquetes**: `core, ext, theme-base, font-awesome, font-ext, <tema>` (los temas locales con `extend` se insertan tras su base).
- **Orden de la cascada**: funciones/mixins de todos los ficheros → bloque `dynamic()` hoisted → resto de `etc` → todos los `var` → los `src` seleccionados;
  después `sass/etc`, `sass/var` y `sass/src` de la app (la app gana).
- **`dynamic()`**: última declaración gana, enlace tardío por dependencias (también a través de cuerpos de `@function`) y promoción transitiva de variables normales; un ciclo es un error con la cadena.
- **Selección por clases**: un `src` del SDK entra solo si su clase está en el bundle (tree-shaking) o en `include`; `etc` y `var` entran siempre.
  `sass/src/Ns/view/main/Main.scss` entra solo si `Ns.view.main.Main` está definida en `src/`.
- **Compatibilidad con Fashion/Compass**: importador propio de `compass/css3` e `images`, API de Fashion para los `.js` de `etc`, `theme_image_exists`, `parsebox`,
  `intersect-arguments` (estático) y las tolerancias de Fashion que Dart Sass rechaza (argumentos ausentes, nombres repetidos, `@function` dentro de `@mixin`).
- **Postproceso**: `rgb(…%)` → hex; `url()` reescritas a ficheros reales (Vite los copia y respeta `base`); comentarios fuera con `stripComments`.
- **Caché**: en `node_modules/.cache/vite-plugin-extjs` (`*-styles.json.gz`); la clave usa el contenido de los `.scss`/`.js` seleccionados y las versiones de Sass y de los paquetes.
- **Dev**: HMR de CSS al tocar un `.scss`/`.js` de estilos; añadir o borrar ficheros bajo `sass/` recarga. Recompilar tarda ~0,6 s (embedded) a ~2 s (`sass`).
- Se mantiene Dart Sass **1.x** (la 3.0 elimina `@import`).

### Límites
- Solo toolkit **modern**; LESS no se soporta (el SDK solo usa SCSS).
- `dynamic()` se resuelve en compilación: no existe en el navegador (sin cambio de variables en caliente).
- Sin slicer de imágenes ni generación de sprites; `intersect_arguments` del JS no se soporta (se resuelve estáticamente).
- **Paridad con Cmd no contrastada**: no hay CSS de referencia; se verifican invariantes (sin `null`/`dynamic(` residuales, prefijos `x-`, fuentes, reglas de componentes clave).
- Sin sourcemap del CSS.
- Los mixins de Compass (`border-radius`, `box-shadow`, prefijos `-moz`/`-webkit`, gradientes heredados) están escritos según la especificación de Compass 1.0, sin comparar con Cmd.
  Desviación deliberada: `opacity` no emite `filter: progid` (IE6–8).
- `theme_image_exists` busca en `<resources>/images/<tema>/<ruta>` (suposición sin contrastar).

## License

MIT
