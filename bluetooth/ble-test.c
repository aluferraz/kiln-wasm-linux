// Linux HCI and L2CAP sockets. The peer address belongs to the virtual
// controller. Select a peripheral in the browser before opening a socket.
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

struct l2_address {
  uint16_t family, psm;
  uint8_t address[6];
  uint16_t cid;
  uint8_t type;
};
static void error(const char *what) {
  perror(what);
  exit(1);
}
static void wait_fd(int fd, int events) {
  struct pollfd item = {fd, events, 0};
  if (poll(&item, 1, 6000) <= 0) {
    errno = ETIMEDOUT;
    error("Bluetooth response");
  }
}
static uint8_t result[520];
static uint16_t word(const uint8_t *p) { return p[0] + p[1] * 256; }
static int receive(int fd) {
  wait_fd(fd, POLLIN);
  int len = read(fd, result, sizeof result);
  if (len < 1)
    error("read ATT");
  return len;
}
static int request(int fd, const uint8_t *msg, size_t n) {
  if (send(fd, msg, n, MSG_NOSIGNAL) != (ssize_t)n)
    error("send ATT");
  return receive(fd);
}
static int open_att(void) {
  int raw = socket(AF_BLUETOOTH, SOCK_RAW, 1);
  if (raw < 0)
    error("Bluetooth HCI socket");
  int rc = -1;
  for (int i = 0; i < 30; i++) {
    rc = ioctl(raw, _IOW('H', 201, int), 0);
    if (!rc || errno == EALREADY)
      break;
    usleep(100000);
  }
  if (rc && errno != EALREADY)
    error("bring up hci0");
  close(raw);
  int fd = socket(AF_BLUETOOTH, SOCK_SEQPACKET | SOCK_NONBLOCK, 0);
  if (fd < 0)
    error("Bluetooth L2CAP socket");
  struct l2_address local = {.family = AF_BLUETOOTH, .cid = 4, .type = 1};
  if (bind(fd, (struct sockaddr *)&local, sizeof local))
    error("bind ATT");
  struct l2_address peer = {
      .family = AF_BLUETOOTH, .address = {2, 0, 0, 0, 0, 2}, .cid = 4, .type = 1};
  if (connect(fd, (struct sockaddr *)&peer, sizeof peer) < 0 && errno != EINPROGRESS)
    error("connect ATT");
  wait_fd(fd, POLLOUT);
  int code = 0;
  socklen_t len = sizeof code;
  if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &code, &len))
    error("check ATT");
  if (code) {
    errno = code;
    error("ATT connection");
  }
  return fd;
}
static int parse_uuid(const char *value, uint8_t *out) {
  char digits[33];
  int n = 0;
  for (; *value; value++) {
    if (*value == '-')
      continue;
    if (n >= 32 || !strchr("0123456789abcdefABCDEF", *value))
      return 0;
    digits[n++] = *value;
  }
  if (n != 4 && n != 32)
    return 0;
  for (int i = 0; i < n / 2; i++) {
    char pair[] = {digits[n - 2 * i - 2], digits[n - 2 * i - 1], 0};
    out[i] = strtoul(pair, NULL, 16);
  }
  return n / 2;
}
static int find_handle(int fd, const uint8_t *uuid, int bytes) {
  unsigned first = 1;
  while (first <= 65535) {
    const uint8_t query[] = {8, first, first >> 8, 255, 255, 3, 0x28};
    int n = request(fd, query, sizeof query);
    if (n < 9 || result[0] != 9 || result[1] < 7)
      break;
    int len = result[1];
    unsigned prev = first;
    for (int i = 2; i + len <= n; i += len) {
      if (len == 5 + bytes && !memcmp(result + i + 5, uuid, bytes))
        return word(result + i + 3);
      first = word(result + i) + 1;
    }
    if (first <= prev)
      break;
  }
  fprintf(stderr, "No matching characteristic in the selected services\n");
  exit(2);
}
static void list_services(int fd) {
  unsigned first = 1;
  while (first <= 65535) {
    const uint8_t query[] = {16, first, first >> 8, 255, 255, 0, 0x28};
    int n = request(fd, query, sizeof query);
    if (n < 8 || result[0] != 17 || result[1] < 6)
      break;
    int len = result[1];
    unsigned prev = first;
    for (int i = 2; i + len <= n; i += len) {
      printf("Service ");
      for (int j = i + len - 1; j >= i + 4; j--)
        printf("%02x", result[j]);
      printf(" handles %u-%u\n", word(result + i), word(result + i + 2));
      first = word(result + i + 2) + 1;
    }
    if (first <= prev)
      break;
  }
}
int main(int argc, char **argv) {
  int list = argc == 2 && !strcmp(argv[1], "--list");
  int notify = argc == 3 && !strcmp(argv[1], "--notify");
  int read_value = argc == 3 && !strcmp(argv[1], "--read");
  int write_value = argc == 4 && !strcmp(argv[1], "--write");
  uint8_t uuid[16];
  int bytes = parse_uuid(argc >= 3 ? argv[2] : "2a19", uuid);
  if (!bytes || (argc != 1 && !list && !notify && !read_value && !write_value)) {
    fprintf(stderr, "Usage: ble-test [--list | --read UUID | --notify UUID | --write UUID HEX]\n");
    return 2;
  }
  int fd = open_att();
  puts("BLE ATT connected");
  if (list) {
    list_services(fd);
    close(fd);
    return 0;
  }
  int handle = find_handle(fd, uuid, bytes);
  int length, offset;
  if (write_value) {
    // Write with response. Limit writes to the default ATT MTU.
    uint8_t packet[23] = {18, handle, handle >> 8};
    size_t digits = strlen(argv[3]);
    if (!digits || digits > 40 || digits % 2 ||
        strspn(argv[3], "0123456789abcdefABCDEF") != digits) {
      fprintf(stderr, "Expected 1 to 20 bytes in hexadecimal\n");
      return 2;
    }
    for (size_t i = 0; i < digits / 2; i++) {
      char pair[] = {argv[3][i * 2], argv[3][i * 2 + 1], 0};
      packet[i + 3] = strtoul(pair, NULL, 16);
    }
    if (request(fd, packet, 3 + digits / 2) != 1 || result[0] != 19) {
      fprintf(stderr, "Write rejected\n");
      return 3;
    }
    puts("GATT write acknowledged");
    close(fd);
    return 0;
  }
  if (notify) {
    // The browser bridge appends a client configuration descriptor to
    // each characteristic that supports notifications or indications.
    const uint8_t subscribe[] = {18, handle + 1, (handle + 1) >> 8, 1, 0};
    if (request(fd, subscribe, sizeof subscribe) != 1 || result[0] != 19) {
      fprintf(stderr, "Cannot subscribe\n");
      return 2;
    }
    length = receive(fd);
    if (length < 3 || result[0] != 27 || word(result + 1) != handle)
      return 3;
    offset = 3;
  } else {
    const uint8_t query[] = {10, handle, handle >> 8};
    length = request(fd, query, sizeof query);
    if (length < 1 || result[0] != 11) {
      fprintf(stderr, "Cannot read characteristic\n");
      return 3;
    }
    offset = 1;
  }
  if (argc == 1 && length == 2)
    printf("BLE battery level %u%%\n", result[1]);
  else {
    printf("%s", notify ? "Notification" : "Value");
    for (int i = offset; i < length; i++)
      printf(" %02x", result[i]);
    puts("");
  }
  close(fd);
  return 0;
}
