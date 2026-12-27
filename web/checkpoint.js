// Keep the timestamp separate so opening the console doesn't copy the entire guest.
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('kiln-v86-0.5.530', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('checkpoint')
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

async function transaction(mode, action) {
  const db = await database
  return new Promise((resolve, reject) => {
    const tx = db.transaction('checkpoint', mode)
    tx.onabort = () => reject(tx.error || Error('Checkpoint changed in another tab. Reload to refresh.'))
    const result = action(tx.objectStore('checkpoint'))
    tx.oncomplete = () => resolve(result.result)
  })
}

export const timestamp = () => transaction('readonly', store => store.get('time'))

export function checkpoint(expectedTime, action, snapshot) {
  return transaction(action === 'load' ? 'readonly' : 'readwrite', store => {
    const check = store.get('time')
    check.onsuccess = () => {
      if (check.result !== expectedTime) store.transaction.abort()
    }
    if (action === 'load') return store.get('state')
    if (action === 'forget') return store.clear()
    store.put(snapshot, 'state')
    store.put(Date.now(), 'time')
    return store.get('time')
  })
}
