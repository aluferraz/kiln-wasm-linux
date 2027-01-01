// Fixed Linux XRGB8888 seat (B,G,R,X in little endian memory).
#include <stdint.h>
#include <stdlib.h>
#include <vpx/vp8cx.h>
#include <vpx/vpx_encoder.h>
enum { W=1024, H=640 };
typedef struct { vpx_codec_ctx_t codec; vpx_image_t *img; int64_t pts; } Encoder;
void *kiln_encoder_new(void) {
    Encoder *e=calloc(1,sizeof *e);
    if(!e)return NULL;
    vpx_codec_enc_cfg_t cfg;
    if(vpx_codec_enc_config_default(vpx_codec_vp8_cx(),&cfg,0))goto fail;
    cfg.g_w=W;cfg.g_h=H;cfg.g_threads=1;cfg.g_lag_in_frames=0;
    cfg.g_timebase.num=1;cfg.g_timebase.den=30;cfg.rc_target_bitrate=2000;
    cfg.rc_end_usage=VPX_VBR;cfg.rc_max_quantizer=30;cfg.kf_max_dist=90;
    if(!(e->img=vpx_img_alloc(NULL,VPX_IMG_FMT_I420,W,H,16)))goto fail;
    if(vpx_codec_enc_init(&e->codec,vpx_codec_vp8_cx(),&cfg,0))goto fail;
    vpx_codec_control(&e->codec,VP8E_SET_CPUUSED,8);
    vpx_codec_control(&e->codec,VP8E_SET_SCREEN_CONTENT_MODE,1);
    return e;
fail:
    if(e->img)vpx_img_free(e->img);
    free(e);return NULL;
}
void kiln_encoder_free(void *arg){
    Encoder *e=arg;
    vpx_codec_destroy(&e->codec);vpx_img_free(e->img);free(e);
}
size_t kiln_encode(void *arg,const uint8_t *src,int force,const uint8_t **out){
    Encoder *e=arg;
    vpx_image_t *f=e->img;
    for(int y=0;y<H;y+=2){
        uint8_t *u=f->planes[1]+y/2*f->stride[1], *v=f->planes[2]+y/2*f->stride[2];
        for(int x=0;x<W;x+=2){
            int r=0,g=0,b=0;
            for(int dy=0;dy<2;dy++){
                const uint8_t *p=src+4*((y+dy)*W+x);
                uint8_t *l=f->planes[0]+(y+dy)*f->stride[0]+x;
                for(int i=0;i<2;i++,p+=4){
                    b+=p[0];g+=p[1];r+=p[2];
                    l[i]=16+((66*p[2]+129*p[1]+25*p[0]+128)>>8);
                }
            }
            u[x/2]=128+((-38*r-74*g+112*b+512)>>10);
            v[x/2]=128+((112*r-94*g-18*b+512)>>10);
        }
    }
    if(vpx_codec_encode(&e->codec,f,e->pts++,1,force?VPX_EFLAG_FORCE_KF:0,VPX_DL_REALTIME))return 0;
    vpx_codec_iter_t it=NULL;
    const vpx_codec_cx_pkt_t *pkt;
    while((pkt=vpx_codec_get_cx_data(&e->codec,&it))){
        if(pkt->kind==VPX_CODEC_CX_FRAME_PKT){
            *out=pkt->data.frame.buf;return pkt->data.frame.sz;
        }
    }
    return 0;
}
