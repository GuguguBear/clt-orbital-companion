import pkg from '../../package.json';

/**
 * Single source of truth for the user-visible application version.
 * Bump package.json on every user-facing update; the HUD, Studio, local
 * Companion and AI Bridge all read this value (or the same package.json).
 */
export const APP_VERSION = String(pkg.version);
export const APP_VERSION_LABEL = `v${APP_VERSION}`;
