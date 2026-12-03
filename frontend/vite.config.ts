import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

function serviceWorker(): Plugin {
  return {
    name: 'folio-service-worker', apply: 'build', enforce: 'post',
    generateBundle: { order: 'post', handler(_options, bundle) {
      const template = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
      const hash = createHash('sha256').update(template)
      const assets: string[] = []
      for (const name of Object.keys(bundle).sort()) {
        const file = bundle[name]
        hash.update(name).update(file.type === 'chunk' ? file.code : file.source)
        if (name !== 'index.html' && !name.endsWith('.map')) assets.push(`/${name}`)
      }
      for (const name of ['favicon.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
        hash.update(name).update(readFileSync(new URL(`./public/${name}`, import.meta.url)))
        assets.push(`/${name}`)
      }
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template
        .replace('__BUILD_HASH__', hash.digest('hex'))
        .replace('/* __BUILD_ASSETS__ */ []', () => JSON.stringify(assets)) })
    } },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version), __VUE_OPTIONS_API__: true, __VUE_PROD_DEVTOOLS__: false, __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false },
  server: { host: '127.0.0.1', proxy: { '/api': process.env.FOLIO_API_URL || 'http://127.0.0.1:8080' } },
})
