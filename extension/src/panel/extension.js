/*
 * Bridge for the ported Dash to Panel sources.
 *
 * Upstream Dash to Panel keeps its settings and window tracker in its own
 * src/extension.js, and every module imports them from './extension.js'. In
 * Pad2PS Dock the single lifecycle lives in /extension.js, so this module
 * re-exports its live bindings and the panel code keeps working unchanged.
 */

export {
  DTP_EXTENSION,
  SETTINGS,
  DESKTOPSETTINGS,
  TERMINALSETTINGS,
  NOTIFICATIONSSETTINGS,
  PERSISTENTSTORAGE,
  EXTENSION_PATH,
  tracker,
} from '../../extension.js'
