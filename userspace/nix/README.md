# Shared ARM64 Nix packages for Kiln

Build the Kiln OS assets first (`npm run kiln-os` in a configured Kiln checkout).
The additional layer needs Nix with the command and flakes features enabled,
Node, Bash, tar, shasum, and Docker capable of running Linux ARM64 containers.
The tested build host used macOS on Apple silicon and Nix 2.34.0.

```sh
bash userspace/nix/build.sh
(cd build/nix && shasum -a 256 -c ../../userspace/nix/SHA256SUMS)
node cli.mjs --distro kiln-agent --nix --run 'hello; /nix/bin/jq -r ".roots" /nix/manifest.json'
node --test userspace/nix/test.mjs
```

The build evaluates pinned Nixpkgs for aarch64-linux and fetches the signed
binary closure from cache.nixos.org into the host Nix store. It verifies NAR
contents and signatures before packaging. No Nix profile, configuration or
daemon changes are needed. The Docker step builds an uncompressed EROFS image,
extracts it, and runs both programs in a chroot containing only the layer.
The 45,948,928-byte reference image contains hello 2.12.2 and jq 1.8.1 with
eight distinct store paths in total, including their shared glibc loader.

Copy `build/nix/packages.erofs` to another Kiln host and pass its absolute path
as the `nix` option to `createKernel` from `native.mjs`. The default path is
selected with `nix: true`. Running the guest needs neither Nix nor Docker.
The guest sees an immutable mount at `/nix`, with absolute symlinks in
`/nix/bin` pointing into `/nix/store`. Use `/nix/bin/jq` to select the pinned
binary explicitly when the base system also supplies jq. The host copy of
`manifest.json` and the embedded `/nix/manifest.json` record the source,
roots, NAR hashes, sizes and dependency edges. The image carries no writable
Nix database or package manager. Package changes require rebuilding the image.

The integration test keeps two guests running against the same image. One
uses a new persistent disk. Both execute hello and query the manifest with
jq, and both reject writes under the store. The test then boots the saved
disk without the layer and checks that private files persisted independently.
