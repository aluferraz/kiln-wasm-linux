import {browserFetch} from "./fetch-bridge.js"
import { ethernetNetwork } from './.lowland/machine/index.ts'
import { machinePlugin } from './.lowland/machine/plugin.ts'
import { network_on } from './.lowland/network/network.ts'
import { udpGateway } from '../network/udp.mjs'
import { dhcpReply } from '../network/dhcp.mjs'
import { bridge } from '../network/bridge.mjs'
import { createNetwork, hostFetchNetwork, guestFetchHandler } from './.lowland/network/index.ts'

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

// The URL supplies only HTTP request metadata. Connections always target
// this VM's own attachment. Never forward redirects to a host fetch client.
export function guestServices(adapter) {
  function guest() {
    if (!adapter) throw Error('Guest networking is disabled')
    return adapter.attachment
  }
  return {
    async connect(options) {
      return guest().connect(typeof options === 'number' ? { port: options } : options)
    },
    async fetch(input, init) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (url.protocol !== 'http:') throw Error('Guest fetch requires an http: URL')
      return guestFetchHandler(guest(), { port: Number(url.port || 80) })(request)
    },
  }
}

export function packageNetwork() {
  const network = createNetwork(hostFetchNetwork({ fetch: repositoryFetch }))
  const attachment = network.attach({})
  return { attachment, plugin: attachment, close: () => network.close() }
}

// The adapter opens the real socket first, so Linux sees ECONNREFUSED on
// failure. Keep each half open until its own FIN. Await writes for flow control.
export function internetNetwork(host) {
  const ethernet = ethernetNetwork()
  const udp = udpGateway(host)
  let gatewayAttached = false
  // Share the gateway port for DHCP replies so the switch learns a single
  // location for the gateway MAC, including after guest lease renewals.
  const network = network_on({
    addPort(receive) {
      if (gatewayAttached) return ethernet.addPort(receive)
      gatewayAttached = true
      const port = ethernet.addPort(frame => {
        const reply = dhcpReply(frame)
        if (reply) return port.send(reply)
        if (!udp(frame, port.send)) return receive(frame)
      })
      return port
    },
    close: ethernet.close,
  }, {
    resolveDns: host.resolveDns,
    async connectTcp(session) {
      return bridge(session, await host.connect(session.target, session.signal))
    },
  })
  const attachment = network.attach({})
  return {
    attachment,
    plugin: {
      configure(setup) {
        attachment[machinePlugin]().configure({
          ...setup,
          args: { add: (...args) => setup.args.add(...args.map(arg =>
            arg.startsWith('ip=') ? 'ip=dhcp' : arg)) },
        })
      },
    },
    close() { network.close(); host.close() },
  }
}

// DNS returns the address of the isolated Fetch NIC. The browser resolves
// the guest Host header itself. There are no external TCP or UDP sockets.
export function fetchNetwork(){
  const adapter=hostFetchNetwork({fetch:browserFetch()})
  const network=createNetwork({
    resolveDns:adapter.resolveDns,
    connectTcp(session){
      if(session.target.hostname!=='198.18.0.1'||session.target.port!==80)
        throw Error('Fetch mode supports HTTP to the virtual peer only')
      return adapter.connectTcp(session)
    }
  })
  const attachment=network.attach({})
  return {attachment,plugin:attachment,close:()=>network.close()}
}
