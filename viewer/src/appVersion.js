/* global __APP_VERSION__ */
// The build version (viewer/package.json, injected by Vite) and the importer record written to reports and manifests.
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown';
export const IMPORTER = Object.freeze({ name: 'oebf-viewer', version: APP_VERSION });
