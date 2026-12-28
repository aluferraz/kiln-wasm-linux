// IWA CSP requires TrustedScriptURL for both worker launches and nested
// CPU workers. Only the immutable worker entry point in this bundle qualifies.
trustedTypes.createPolicy('default', {
  createScriptURL(input) {
    const url = new URL(input, self.location.href)
    if (url.origin !== self.location.origin || !/^\/assets\/worker-[\w-]+\.js$/.test(url.pathname) ||
        url.search || url.hash) throw new TypeError('Unexpected worker URL')
    return url.href
  }
})
