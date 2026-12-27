// Stream in both directions independently. A TCP FIN closes only one half.
export async function bridge({ readable, writable }, peer) {
  const writer = writable.getWriter()
  async function send() {
    for await (const bytes of readable) await peer.write(bytes)
    await peer.write(null)
  }
  async function receive() {
    for (;;) {
      const { value, done } = await peer.read()
      if (done) return writer.close()
      await writer.write(value)
    }
  }
  try { await Promise.all([send(), receive()]) }
  finally { peer.close() }
}
