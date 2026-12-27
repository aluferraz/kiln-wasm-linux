import { createNetwork, hostFetchNetwork } from './.lowland/network/index.ts'

// The guest speaks HTTP. Lowland converts that to a candidate HTTPS URL.
// Rebuild each request from scratch to avoid forwarding guest headers or tokens.
function repositoryFetch({ url, method, signal }) {
  const target = new URL(url)
  if (target.origin !== 'https://assets.low.land' || target.search ||
      !/^\/apk\/wasm32\/(Packages\.adb|[A-Za-z0-9._+-]+\.apk)$/.test(target.pathname) ||
      (method !== 'GET' && method !== 'HEAD')) {
    return new Response('Repository access only\n', { status: 403 })
  }
  return fetch(target, {
    method, signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
  })
}

export function packageNetwork() {
  const network = createNetwork(hostFetchNetwork({ fetch: repositoryFetch }))
  return { plugin: network.attach({}), close: () => network.close() }
}
