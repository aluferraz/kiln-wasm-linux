// hardwareConcurrency is the browser's available logical CPU count.
export function cpuCount(override,threads,profile){
  if(/^[1-8]$/.test(override))return Number(override)
  if(!Number.isSafeInteger(threads)||threads<1)return 2
  // Higher automatic SMP counts have stalled in GNOME startup.
  return Math.min(['ubuntu-iso','ubuntu-touch'].includes(profile)?2:8,Math.max(1,Math.floor(threads/2)))
}
export function initialNetwork({profile,direct,standalone,offline}){
  if(offline)return 'offline'
  if(direct && profile==='chiaki')return 'direct'
  return standalone?'offline':'internet'
}
