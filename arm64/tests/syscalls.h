// Exercise AArch64 layouts directly, including the case where a command
// installs its own handler but asks Linux for the signal-return trampoline.
static volatile int caught;
static void handler(int sig, const int *info, void *context) {
  if (sig == 10 && info[0] == sig && context)
    caught = sig;
  if (sig == 33 && info[0] == sig && info[2] == -6 && context)
    caught = sig;
  if (sig == 10 && info[2] == -1 && info[6] == 0x5137)
    caught = info[6];
  if (sig == 11 && info[0] == sig && context) {
    // ucontext.uc_mcontext.pc is 440 bytes from ucontext's base.
    // Resume after the faulting load to test the guest-editable frame.
    ((word *)context)[55] += 4;
    caught = sig;
  }
}
static void syscall_tests(void) {
  // FUTEX_WAKE_OP_PRIVATE, ADD -1 followed by OR (1 << 5).
  unsigned gate=0, counter=4;
  check(call(98,(word)&gate,133,1,1,(word)&counter,0x10fff004)==0);
  check(counter==3);
  check(call(98,(word)&gate,133,1,1,(word)&counter,0xa0005003)==0);
  check(counter==35);
  check(call(98,(word)&gate,133,1,1,(word)&counter+1,0)==-22);
  word act[4] = {(word)handler, 4, 0, 0};
  check(call(134, 10, (word)act, 0, 8, 0, 0) == 0);
  check(sc(129, sc(172, 0, 0, 0), 10, 0) == 0);
  check(caught == 10);
  long self = sc(172, 0, 0, 0);
  int self_fd = sc(434, self, 0, 0);
  check(self_fd >= 0);
  int queued[32] = {10, 0, -1, 0, self, sc(174, 0, 0, 0), 0x5137};
  check(sc(424, self_fd, 10, queued) == 0);
  check(caught == 0x5137);
  check(sc(57, self_fd, 0, 0) == 0);
  check(call(134, 33, (word)act, 0, 8, 0, 0) == 0);
  word bit = 1ul << 32, saved = 0;
  check(call(135, 0, (word)&bit, 0, 8, 0, 0) == 0);
  check(sc(131, self, sc(178, 0, 0, 0), 33) == 0);
  check(caught == 0x5137);
  check(call(135, 1, (word)&bit, (word)&saved, 8, 0, 0) == 0);
  check((saved & bit) && caught == 33);
  check(call(134, 11, (word)act, 0, 8, 0, 0) == 0);
  asm volatile("ldr xzr, [%0]" ::"r"((word)0) : "memory");
  check(caught == 11);
  act[0] = 0;
  check(call(134, 11, (word)act, 0, 8, 0, 0) == 0);
  check(call(134, 10, (word)act, 0, 8, 0, 0) == 0);

  static unsigned groups[65536];
  check(sc(158, 65536, groups, 0) >= 0);
  long file = sc(279, "mmcheck", 1, 0);
  check(file >= 0);
  check(sc(32, file, 6, 0) == 0);
  word parts[4] = {(word) "ab", 2, (word) "cd", 2};
  check(call(70, file, (word)parts, 2, 4096, 0, 0) == 4);
  check(sc(62, file, 0, 1) == 0);
  char readback[4];
  parts[0] = (word)readback;
  parts[2] = (word)(readback + 2);
  check(call(69, file, (word)parts, 2, 4096, 0, 0) == 4);
  check(readback[0] == 'a' && readback[3] == 'd');
  word statx[32];
  check(call(291, file, (word) "", 0x1000, 0x200, (word)statx, 0) == 0);
  check(statx[5] == 4100);
  check(sc(57, file, 0, 0) == 0);
  long timer = sc(85, 1, 0, 0);
  word interval[4] = {0, 0, 0, 1000000};
  check(timer >= 0);
  check(call(86, timer, 0, (word)interval, 0, 0, 0) == 0);
  struct {
    int fd;
    short events, revents;
  } pollfd = {(int)timer, 1, 0};
  word timeout[2] = {2, 0};
  check(call(73, (word)&pollfd, 1, (word)timeout, 0, 0, 0) == 1);
  check((pollfd.revents & 1) && timeout[0] < 2);
  check(sc(57, timer, 0, 0) == 0);
  int pair[2];
  check(call(199, 1, 2, 0, (word)pair, 0, 0) == 0);
  long ep = sc(20, 0, 0, 0);
  check(ep >= 0);
  word event[2] = {1, 0xfedcba9876543210ul}, reply[2];
  check(call(21, ep, 1, pair[1], (word)event, 0, 0) == 0);
  long fd = sc(19, 7, 0, 0);
  check(fd >= 0);
  word rights[3] = {20, 1ul << 32 | 1, (word)fd};
  word payload[4] = {(word) "abc", 3, (word) "def", 3};
  word msg[8] = {0, 0, (word)payload, 2, (word)rights, sizeof rights, 0, 0};
  check(sc(211, pair[0], msg, 0) == 6);
  check(call(22, ep, (word)reply, 1, 0, 0, 8) == 1);
  check((reply[0] & 1) && reply[1] == event[1]);
  char text[6];
  payload[0] = (word)text;
  payload[2] = (word)(text + 3);
  rights[2] = -1;
  check(sc(212, pair[1], msg, 0) == 6);
  check(text[0] == 'a' && text[5] == 'f');
  check(rights[0] == 20 && (int)rights[2] >= 0 && (int)rights[2] != fd);
  word value;
  check(sc(63, rights[2], &value, 8) == 8 && value == 7);
  check(sc(57, rights[2], 0, 0) == 0);
  msg[4] = msg[5] = 0;
  check(call(269, pair[0], (word)msg, 1, 0, 0, 0) == 1 && (int)msg[7] == 6);
  msg[7] = 0;
  check(call(243, pair[1], (word)msg, 1, 64, 0, 0) == 1 && (int)msg[7] == 6);
  check(sc(57, fd, 0, 0) == 0);
  check(sc(57, pair[0], 0, 0) == 0);
  check(sc(57, pair[1], 0, 0) == 0);
  check(sc(57, ep, 0, 0) == 0);
  // Exercise the same CLOEXEC handoff used by service managers. The
  // original descriptor is closed by exec, binfmt_misc supplies AT_EXECFD.
  int pidfd = -1;
  long pid = sc(220, 0x1011, 0, &pidfd);
  check(pid >= 0);
  if (!pid) {
    long image = sc(56, -100, "/opt/arm64/busybox", 02000000);
    check(image >= 0);
    if (image != 99)
      check(sc(24, image, 99, 02000000) == 99);
    const char *args[] = {"busybox", "true", 0};
    sc(221, "/proc/self/fd/99", args, 0);
    sc(93, 126, 0, 0);
  }
  check(pidfd >= 0);
  int info[32];
  word usage[18];
  check(call(95, 3, pidfd, (word)info, 4, (word)usage, 0) == 0);
  check(info[4] == pid && info[6] == 0);
  check(sc(57, pidfd, 0, 0) == 0);
  say("AArch64 signals, files, events, socket messages and pidfd exec passed\n");
}
