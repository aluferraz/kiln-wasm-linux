import { images } from './images.mjs'
import { execFileSync } from 'node:child_process'
for (const image of Object.values(images)) {
  execFileSync('docker', ['pull', '--platform=linux/arm64', image], {
    stdio: 'inherit',
  })
}
