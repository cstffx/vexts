export interface ValidationResult {
  hasErrors: boolean;
  errors: string[];
  count?: number;
}

function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Validar y reportar xtypes no mapeados.
 */
export function validateXtypes(unmappedXtypes: Set<string>, verbose: boolean = false): ValidationResult {
  if (unmappedXtypes.size === 0) {
    return { hasErrors: false, errors: [] };
  }

  const errors: string[] = [];
  const xtypesList = Array.from(unmappedXtypes).sort();

  for (const xtype of xtypesList) {
    const message = `
[ExtJS Xtype Error] Unmapped xtype: '${xtype}'

The xtype '${xtype}' is used in your application but no component class
defines it. This will cause a runtime error when the component is created.

SOLUTION:
--------
Either:
1. Define the component with xtype:
   Ext.define('MyApp.${capitalize(xtype)}', {
     extend: 'Ext.Component',
     xtype: '${xtype}'
   });

2. Or use the widget. alias format:
   Ext.define('MyApp.${capitalize(xtype)}', {
     extend: 'Ext.Component',
     alias: 'widget.${xtype}'
   });

NEXT STEPS:
----------
- Add one of the above Ext.define() blocks to your app
- Make sure the requires[] or alias is properly configured
- Rebuild the bundle

Location: Check your src/ files for: xtype: '${xtype}'
    `.trim();

    errors.push(message);

    if (verbose) {
      console.error(`[xtype-validator] ERROR: Unmapped xtype '${xtype}'`);
    }
  }

  return {
    hasErrors: true,
    errors,
    count: unmappedXtypes.size,
  };
}

/**
 * Formatea errores para mostrar en consola de Vite.
 */
export function formatXtypeErrorsForVite(validation: ValidationResult): string {
  if (!validation.hasErrors) return '';

  const separator = '━'.repeat(80);
  const header = `\n${separator}\n⚠️  ExtJS BUILD ERROR: ${validation.count} unmapped xtype(s) detected\n${separator}\n`;

  return header + validation.errors.join('\n' + separator + '\n') + '\n' + separator + '\n';
}
