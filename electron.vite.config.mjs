/**
 * @file Build configuration of the three parts of the app (main, preload, renderer).
 */

import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// Content security policy of the interface: no external or inline script, images only
// local or from TMDB. Added to the production build only (in development, Vite needs
// inline scripts for hot reloading).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://image.tmdb.org",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

/**
 * Vite plugin that injects the CSP into index.html at build time.
 *
 * @returns {import('vite').Plugin} Plugin.
 */
function csp () {
  return {
    name: 'watchparty-csp',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
  }
}

export default defineConfig({
  main: {
    build: { externalizeDeps: true }
  },
  preload: {
    build: {
      externalizeDeps: true,
      // CommonJS preload: required with sandbox: true
      rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    plugins: [react(), csp()],
    resolve: { alias: { '@': resolve('src/renderer/src') } }
  }
})
