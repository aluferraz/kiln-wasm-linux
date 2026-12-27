// Linux V4L2 read-mode discovery and capture controls. Do not pass pointer
// or mmap-based buffer operations through to the 32-bit Wasm kernel.
static s64 camera_ioctl(int fd, unsigned op, u64 arg) {
  u32 data[52] = {0};
  unsigned bytes = (op >> 16) & 0x3fff;
  bool format = false;
  switch (op) {
  case _IOR('V', 0, u8[104]):  // QUERYCAP
  case _IOR('V', 38, u32):     // G_INPUT
    break;
  case _IOWR('V', 4, u8[208]):  // G_FMT
  case _IOWR('V', 5, u8[208]):  // S_FMT
  case _IOWR('V', 64, u8[208]): // TRY_FMT
    if (!copyin(data, arg, bytes))
      return -EFAULT;
    if (data[0] != 1) // single-plane V4L2_BUF_TYPE_VIDEO_CAPTURE only
      return -EINVAL;
    // The pointer-containing v4l2_format union is 4-byte aligned on Wasm.
    memmove(data + 1, data + 2, 200);
    op -= 4U << 16;
    format = true;
    break;
  case _IOWR('V', 2, u8[64]):  // ENUM_FMT
  case _IOWR('V', 26, u8[80]): // ENUMINPUT
  case _IOWR('V', 39, u32):    // S_INPUT
  case _IOWR('V', 74, u8[44]): // ENUM_FRAMESIZES
    if (!copyin(data, arg, bytes))
      return -EFAULT;
    break;
  default:
    return -ENOTTY;
  }
  if (ioctl(fd, (int)op, data) < 0)
    return -errno;
  if (format) {
    memmove(data + 2, data + 1, 200);
    data[1] = 0;
  }
  return copyout(arg, data, bytes) ? 0 : -EFAULT;
}
