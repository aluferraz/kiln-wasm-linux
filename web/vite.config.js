import { defineConfig } from 'vite'

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  base: './',
  server: {headers, watch: null},
  preview: {headers},
  worker: {format:'es'},
  build: {
    target: 'esnext',
    rolldownOptions: {
      input: { index: 'index.html', chiaki: 'chiaki.html', kernel: 'kernel.js' },
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: '[name].js' },
    },
  },
})
