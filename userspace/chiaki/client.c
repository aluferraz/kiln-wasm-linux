// LAN Remote Play bridge. One process per action. Keep stdout binary-only.
#include <arpa/inet.h>
#include <errno.h>
#include <poll.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <chiaki/base64.h>
#include <chiaki/discovery.h>
#include <chiaki/session.h>

static ChiakiLog quiet;
static bool ps5;
static const char *host;
static atomic_bool found, done, failed;

// Callbacks may run concurrently. Serialize the complete record, including flush.
static void frame(char kind, const void *data, size_t n)
{
    if (n > UINT32_MAX) _exit(1);
    uint8_t header[] = {kind, n >> 24, n >> 16, n >> 8, n};
    flockfile(stdout);
    if (fwrite(header, 1, sizeof header, stdout) != sizeof header ||
        fwrite(data, 1, n, stdout) != n || fflush(stdout)) _exit(1);
    funlockfile(stdout);
}

static void status(const char *s) { frame('S', s, strlen(s)); }
static int fail(const char *s)
{
    failed = true;
    frame('E', s, strlen(s));
    return 1;
}

static void discovered(ChiakiDiscoveryHost *h, void *user)
{
    (void)user;
    if (found || !h->host_addr || strcmp(host, h->host_addr) ||
        !h->device_discovery_protocol_version ||
        strcmp(h->device_discovery_protocol_version, ps5 ?
            CHIAKI_DISCOVERY_PROTOCOL_VERSION_PS5 : CHIAKI_DISCOVERY_PROTOCOL_VERSION_PS4))
        return;
    if (h->state == CHIAKI_DISCOVERY_HOST_STATE_READY)
        status(ps5 ? "PS5 ready" : "PS4 ready");
    else if (h->state == CHIAKI_DISCOVERY_HOST_STATE_STANDBY)
        status(ps5 ? "PS5 standby" : "PS4 standby");
    else return;
    found = true;
}

static int discover(struct sockaddr_in addr)
{
    ChiakiDiscovery d;
    ChiakiDiscoveryThread t;
    ChiakiDiscoveryPacket pkt = {
        .cmd = CHIAKI_DISCOVERY_CMD_SRCH,
        .protocol_version = ps5 ? CHIAKI_DISCOVERY_PROTOCOL_VERSION_PS5 :
                                  CHIAKI_DISCOVERY_PROTOCOL_VERSION_PS4
    };
    addr.sin_port = htons(ps5 ? CHIAKI_DISCOVERY_PORT_PS5 : CHIAKI_DISCOVERY_PORT_PS4);
    if (chiaki_discovery_init(&d, &quiet, AF_INET))
        return fail("Discovery socket failed");
    if (chiaki_discovery_thread_start(&t, &d, discovered, NULL)) {
        chiaki_discovery_fini(&d);
        return fail("Discovery listener failed");
    }
    ChiakiErrorCode err = CHIAKI_ERR_SUCCESS;
    for (int attempt = 0; attempt < 3 && !found; ++attempt) {
        err = chiaki_discovery_send(&d, &pkt, (struct sockaddr *)&addr, sizeof addr);
        if (err) break;
        for (int i = 0; i < 20 && !found; ++i) poll(NULL, 0, 50);
    }
    chiaki_discovery_thread_stop(&t);
    chiaki_discovery_fini(&d);
    return found ? 0 : fail(err ? "Discovery send failed" : "No matching console replied");
}

static void registered(ChiakiRegistEvent *event, void *user)
{
    if (event->type != CHIAKI_REGIST_EVENT_TYPE_FINISHED_SUCCESS ||
        !event->registered_host) return;
    // K holds only the registration key and morning key, never AP credentials.
    uint8_t keys[32];
    memcpy(keys, event->registered_host->rp_regist_key, 16);
    memcpy(keys + 16, event->registered_host->rp_key, 16);
    frame('K', keys, sizeof keys);
    *(bool *)user = true;
}

static int pair_console(void)
{
    ChiakiRegistInfo info = {
        .target = ps5 ? CHIAKI_TARGET_PS5_1 : CHIAKI_TARGET_PS4_10,
        .host = host
    };
    char account[14], pin[10];
    size_t len = sizeof info.psn_account_id;
    if (!fgets(account, sizeof account, stdin) ||
        strspn(account, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/") != 11 ||
        strcmp(account + 11, "=\n") ||
        chiaki_base64_decode(account, 12, info.psn_account_id, &len) ||
        len != sizeof info.psn_account_id)
        return fail("Expected an 8-byte base64 PSN account ID");
    if (!fgets(pin, sizeof pin, stdin) || strspn(pin, "0123456789") != 8 || pin[8] != '\n')
        return fail("Expected an eight-digit pairing PIN");
    info.pin = strtoul(pin, NULL, 10);
    ChiakiRegist r;
    bool success = false;
    if (chiaki_regist_start(&r, &quiet, &info, registered, &success))
        return fail("Could not start registration");
    chiaki_regist_fini(&r); // joins registration thread
    return success ? 0 : fail("Registration failed. Check account ID and pairing PIN.");
}

static void event_cb(ChiakiEvent *e, void *user)
{
    (void)user;
    if (e->type == CHIAKI_EVENT_CONNECTED) status("Connected");
    if (e->type == CHIAKI_EVENT_LOGIN_PIN_REQUEST) {
        fail("Console login passcode required. Sign in on the console first.");
        done = true;
    }
    if (e->type == CHIAKI_EVENT_QUIT) {
        if (!failed) {
            const char *reason = chiaki_quit_reason_string(e->quit.reason);
            if (chiaki_quit_reason_is_error(e->quit.reason)) fail(reason);
            else status(reason);
        }
        done = true;
    }
}

static bool video(uint8_t *data, size_t n, int32_t lost, bool recovered, void *user)
{
    (void)lost; (void)recovered; (void)user;
    frame('V', data, n);
    return true;
}

static void audio_header(ChiakiAudioHeader *h, void *user)
{
    (void)user;
    if (h->rate != 48000 || h->channels != 2) {
        fail("Expected 48 kHz stereo audio");
        done = true;
    }
}

static void audio(uint8_t *data, size_t n, void *user)
{
    (void)user;
    if (!done && n) frame('A', data, n);
}

static uint16_t le16(const uint8_t *p) { return p[0] | (p[1] << 8); }

// Poll so a quit callback can end the session even with idle or partial input.
static bool receive(uint8_t *p, size_t n)
{
    struct pollfd fd = { .fd = STDIN_FILENO, .events = POLLIN };
    while (n && !done) {
        int ready = poll(&fd, 1, 100);
        if (!ready || (ready < 0 && errno == EINTR)) continue;
        if (ready < 0) return false;
        ssize_t count = read(fd.fd, p, n);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        p += count;
        n -= count;
    }
    return !n;
}

static int play(void)
{
    ChiakiConnectInfo info = { .ps5 = ps5, .host = host, .packet_loss_max = 0.05,
                               .enable_idr_on_fec_failure = true };
    if (!receive((uint8_t *)info.regist_key, sizeof info.regist_key) ||
        !receive(info.morning, sizeof info.morning))
        return fail("Incomplete registration keys");
    chiaki_connect_video_profile_preset(&info.video_profile,
        CHIAKI_VIDEO_RESOLUTION_PRESET_720p, CHIAKI_VIDEO_FPS_PRESET_30);
    info.video_profile.codec = CHIAKI_CODEC_H264;
    ChiakiSession s;
    if (chiaki_session_init(&s, &info, &quiet)) return fail("Session initialization failed");
    ChiakiAudioSink sink = { .header_cb = audio_header, .frame_cb = audio };
    chiaki_session_set_audio_sink(&s, &sink);
    chiaki_session_set_video_sample_cb(&s, video, NULL);
    chiaki_session_set_event_cb(&s, event_cb, NULL);
    if (chiaki_session_start(&s)) {
        chiaki_session_fini(&s);
        return fail("Session start failed");
    }
    ChiakiControllerState pad;
    chiaki_controller_state_set_idle(&pad);
    uint8_t p[14];
    while (receive(p, sizeof p)) {
        pad.buttons = le16(p) | ((uint32_t)le16(p + 2) << 16);
        pad.l2_state = p[4];
        pad.r2_state = p[5];
        pad.left_x = (int16_t)le16(p + 6);
        pad.left_y = (int16_t)le16(p + 8);
        pad.right_x = (int16_t)le16(p + 10);
        pad.right_y = (int16_t)le16(p + 12);
        chiaki_session_set_controller_state(&s, &pad);
    }
    chiaki_session_stop(&s);
    chiaki_session_join(&s);
    chiaki_session_fini(&s);
    return failed ? 1 : 0;
}

int main(int argc, char **argv)
{
    if (argc < 3 || argc > 4 || (argc == 4 && strcmp(argv[3], "ps4") && strcmp(argv[3], "ps5")))
        return fail("Expected discover|register|play IPv4 [ps4|ps5]");
    host = argv[2];
    ps5 = argc == 3 || !strcmp(argv[3], "ps5");
    struct sockaddr_in addr = { .sin_family = AF_INET };
    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1 ||
        !addr.sin_addr.s_addr || ntohl(addr.sin_addr.s_addr) >= 0xe0000000U)
        return fail("Expected a unicast IPv4 address");
    chiaki_log_init(&quiet, 0, NULL, NULL);
    if (chiaki_lib_init()) return fail("Chiaki initialization failed");
    if (!strcmp(argv[1], "discover")) return discover(addr);
    if (!strcmp(argv[1], "register")) return pair_console();
    if (!strcmp(argv[1], "play")) return play();
    return fail("Unknown action");
}
