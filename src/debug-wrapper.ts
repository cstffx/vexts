/**
 * Injects error tracking into bundle for Ext.define() debugging.
 * Helps identify which class fails during definition.
 */
export function injectDebugWrapper(bundleCode: string): string {
  const debugCode = `
(function() {
  const originalDefine = Ext.define;
  const classStack = [];

  Ext.define = function(className, data, createdFn) {
    classStack.push(className);
    try {
      console.log('[Ext.define] Processing:', className);
      return originalDefine.call(this, className, data, createdFn);
    } catch (e) {
      console.error('[Ext.define] FAILED for class:', className);
      console.error('[Ext.define] Stack:', classStack.join(' -> '));
      console.error('[Ext.define] Error:', e.message);
      console.error('[Ext.define] Full error:', e);
      throw e;
    } finally {
      classStack.pop();
    }
  };
})();
`;

  return debugCode + '\n' + bundleCode;
}
