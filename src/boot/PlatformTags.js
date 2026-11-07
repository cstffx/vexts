/**
 * @class Ext.platformTags
 * Platform detection and environment tags object
 * Provides properties describing the current device/platform for use in
 * platformConfig and responsiveConfig statements.
 *
 * This is loaded as a primary class to ensure platformTags is available
 * early in the class loading sequence before classes like Ext.panel.Buttons
 * attempt to access it.
 *
 * @private
 */

// Ensure Ext namespace exists
if (typeof Ext === 'undefined') {
  var Ext = {};
}

// @define Ext.platformTags
// @pragma:define:/vite-plugins/extjs/PlatformTags.js

Ext.platformTags = {
  /**
   * @property {Boolean} phone
   */
  phone: false,

  /**
   * @property {Boolean} tablet
   */
  tablet: false,

  /**
   * @property {Boolean} desktop
   */
  desktop: true,

  /**
   * @property {Boolean} touch
   */
  touch: false,

  /**
   * @property {Boolean} safari
   */
  safari: false,

  /**
   * @property {Boolean} chrome
   */
  chrome: false,

  /**
   * @property {Boolean} firefox
   */
  firefox: false,

  /**
   * @property {Boolean} windows
   */
  windows: false,

  /**
   * @property {Boolean} mac
   */
  mac: false,

  /**
   * @property {Boolean} ios
   */
  ios: false,

  /**
   * @property {Boolean} android
   */
  android: false,

  /**
   * @property {Boolean} blackberry
   */
  blackberry: false,

  /**
   * @property {Boolean} tizen
   */
  tizen: false
};
