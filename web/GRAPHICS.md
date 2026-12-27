# WebGPU from the Linux shell

Use a WebGPU-capable browser over HTTPS or localhost with graphics acceleration enabled. The GPU belongs to the client running the browser. Opening the site on another computer uses that computer's adapter. Terminal and storage continue to work if WebGPU is unavailable.

| Guest command | Observable result |
|---|---|
| `webgpu info` | Adapter vendor, architecture and fallback flag |
| `webgpu matmul` | A 2×2 test multiplication with result [19,22,43,50] |
| `webgpu demo` | A WebGPU fragment shader renders a Mandelbrot image beside the terminal |
| `webgpu fb` | A Linux program writes a color pattern to the DRM framebuffer through /dev/fb0 |
| `webgpu run` | Accept one JSON request on stdin and return JSON on stdout |

```sh
echo '{"op":"add","a":[1,2,3],"b":[10,20,30]}' | webgpu run
echo '{"op":"matmul","m":1,"k":3,"n":1,"a":[2,3,4],"b":[5,6,7]}' | webgpu run
echo '{"op":"mandelbrot","width":960,"height":540,"centerX":-0.74,"centerY":0.11,"scale":0.035,"iterations":300}' | webgpu run
```

Matrices are row-major float32 arrays. Each dimension is 1–256. Vector operations accept up to 65,536 elements. The API accepts finite input and fixed kernels. It does not expose arbitrary shader compilation. The raw transport is a guest-initiated Linux AF_VSOCK stream to CID 2, port 4280. One request and one reply each have a 4-byte little-endian JSON byte count followed by UTF-8 JSON. Maximum message size is 4 MiB.

WebGPU compute passes execute arithmetic and return mapped result buffers. The Mandelbrot command uses a render pass. Linux DRM also exposes an 800×600 virtio-gpu 2D scanout. Writes to /dev/fb0 reach a kernel shadow framebuffer, dirty GEM pages and virtio transfer/flush commands. The host presents them through WebGPU. A separate guest Vulkan compute ICD runs SPIR-V through Naga and WebGPU. The EGL/GL/GLES driver uses WebGL 2. VA-API uses WebCodecs for VP8 and VP9. The X11 profile uses Xvfb and twm. Direct framebuffer mmap and a full Vulkan graphics stack are unavailable. See [driver coverage](../graphics/README.md). WebGPU acceleration is available in the browser UI. The terminal-only Node launcher does not supply a GPU.

Run `npm run test:gpu` from the repository root after building. Set REQUIRE_HARDWARE=1 to reject fallback adapters in the guest integration test. Override KILN_URL to test a live site. The standalone renderer test also compares GPU results against CPU calculations and validates pixel readback.
