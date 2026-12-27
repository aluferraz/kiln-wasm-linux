import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

for (const model of ['ft232r', 'cp2102', 'ch340']) {
  execFileSync(process.execPath, [fileURLToPath(new URL('../web/usb.test.js', import.meta.url))], {
    env: { ...process.env, USB_MODEL: model }, stdio: 'inherit', timeout: 90000,
  })
}
