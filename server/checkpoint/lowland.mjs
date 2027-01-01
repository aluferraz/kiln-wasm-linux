// Applied by web/assets.js after the lane patches. No Node imports in web builds.
export async function installCheckpoint(patch){
  const edit=(from,to)=>patch('machine/boot.ts',from,to)
  await edit('  maxPages?: number;',`  maxPages?: number;
  /** Native host hook. Activated only by explicit request. */
  checkpoint?: {
    read(url: URL): ReturnType<typeof platform.read_wasm>;
    prepare(input: { imports: Imports; module: WebAssembly.Module;
      tree: Uint8Array; initrd: Uint8Array; maxPages: number }): (instance: Instance) => void;
  };`)
  await edit('async function read_resources() {','async function read_resources(read = platform.read_wasm) {')
  await edit('await platform.read_wasm(', 'await read(')
  await edit('= await load_resources();',`= options.checkpoint
      ? await read_resources(options.checkpoint.read) : await load_resources();`)
  await edit('"rng-seed": crypto.getRandomValues(new Uint8Array(64)),',
    '...(options.checkpoint ? {} : { "rng-seed": crypto.getRandomValues(new Uint8Array(64)) }),')
  await edit('    const imports = {',`    const tree = generate_devicetree(devicetree);
    const initrd = join_archives(archives);
    const imports = {`)
  await edit('boot_blob(generate_devicetree(devicetree))','boot_blob(tree)')
  await edit('boot_blob(join_archives(archives))','boot_blob(initrd)')
  await edit('    instance = (await WebAssembly.instantiate(vmlinux, imports)) as Instance;',`    const resume = options.checkpoint?.prepare({ imports, module: vmlinux, tree, initrd, maxPages: maximum_pages });
    instance = (await WebAssembly.instantiate(vmlinux, imports)) as Instance;`)
  await edit('    instance.exports.boot();','    if (resume) resume(instance); else instance.exports.boot();')
}
