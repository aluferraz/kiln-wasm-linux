// Generate two original 64x48 I420 frames per codec at build time.
// A flat field changes luma between the key and inter-coded frame.
#include <vpx/vpx_encoder.h>
#include <vpx/vp8cx.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static void check(vpx_codec_err_t code) {
  if (code) {
    fprintf(stderr, "libvpx: %s\n", vpx_codec_err_to_string(code));
    exit(1);
  }
}
static void encode(int codec, vpx_codec_iface_t *iface) {
  vpx_codec_ctx_t ctx;
  vpx_codec_enc_cfg_t config;
  check(vpx_codec_enc_config_default(iface, &config, 0));
  config.g_w = 64;
  config.g_h = 48;
  config.g_lag_in_frames = 0;
  config.kf_mode = VPX_KF_DISABLED;
  config.rc_target_bitrate = 128;
  check(vpx_codec_enc_init(&ctx, iface, &config, 0));
  vpx_image_t *img = vpx_img_alloc(NULL, VPX_IMG_FMT_I420, 64, 48, 1);
  if (!img)
    exit(1);
  for (int i = 0; i < 2; i++) {
    memset(img->planes[0], i ? 160 : 70, 64 * 48);
    memset(img->planes[1], 100, 32 * 24);
    memset(img->planes[2], 190, 32 * 24);
    check(vpx_codec_encode(&ctx, img, i, 1, i ? 0 : VPX_EFLAG_FORCE_KF, VPX_DL_GOOD_QUALITY));
    vpx_codec_iter_t iter = NULL;
    const vpx_codec_cx_pkt_t *packet;
    int found = 0;
    while ((packet = vpx_codec_get_cx_data(&ctx, &iter))) {
      if (packet->kind != VPX_CODEC_CX_FRAME_PKT)
        continue;
      if (!!(packet->data.frame.flags & VPX_FRAME_IS_KEY) != (i == 0))
        exit(1);
      printf("static unsigned char vp%d_%d[]={", codec, i);
      for (size_t j = 0; j < packet->data.frame.sz; j++)
        printf("%u,", ((uint8_t *)packet->data.frame.buf)[j]);
      puts("};");
      found++;
    }
    if (found != 1)
      exit(1);
  }
  vpx_img_free(img);
  check(vpx_codec_destroy(&ctx));
}
int main(void) {
  encode(8, vpx_codec_vp8_cx());
  encode(9, vpx_codec_vp9_cx());
  return 0;
}
