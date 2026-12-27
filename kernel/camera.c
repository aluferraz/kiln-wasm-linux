// SPDX-License-Identifier: GPL-2.0-only
/* Kiln virtio camera. A single device-writable descriptor carries one raw
 * YUYV frame. Zero-length completions indicate the browser revoked capture.
 * Only the bounce buffer is shared with virtio, never a userspace buffer.
 */
#include <linux/virtio.h>
#include <linux/virtio_config.h>
#include <linux/module.h>
#include <media/v4l2-device.h>
#include <media/v4l2-ioctl.h>
#include <media/videobuf2-vmalloc.h>

#define KILN_CAMERA_ID 0x4b43
#define WIDTH 320
#define HEIGHT 240
#define FRAME_SIZE (WIDTH * HEIGHT * 2)

struct capture {
	struct vb2_v4l2_buffer buffer;
	struct list_head link;
};

struct camera {
	struct v4l2_device v4l2;
	struct video_device video;
	struct vb2_queue queue;
	struct mutex mutex;
	struct list_head pending;
	spinlock_t lock;
	struct virtqueue *vq;
	void *pixels;
	bool streaming, busy, discard, removed;
	u32 sequence;
};

static void request_frame(struct camera *cam)
{
	struct scatterlist sg;

	if (!cam->streaming || cam->busy || list_empty(&cam->pending))
		return;
	sg_init_one(&sg, cam->pixels, FRAME_SIZE);
	if (virtqueue_add_inbuf(cam->vq, &sg, 1, cam, GFP_ATOMIC)) {
		cam->streaming = false;
		vb2_queue_error(&cam->queue);
		return;
	}
	cam->busy = true;
	virtqueue_kick(cam->vq);
}

static void frame_ready(struct virtqueue *vq)
{
	struct camera *cam = vq->vdev->priv;
	struct capture *cap;
	struct vb2_buffer *vb;
	unsigned long flags;
	unsigned int len;

	spin_lock_irqsave(&cam->lock, flags);
	if (cam->removed || !virtqueue_get_buf(vq, &len))
		goto out;
	cam->busy = false;
	if (cam->discard) {
		cam->discard = false;
		request_frame(cam);
		goto out;
	}
	if (!cam->streaming || list_empty(&cam->pending))
		goto out;
	if (len != FRAME_SIZE) {
		cam->streaming = false;
		vb2_queue_error(&cam->queue);
		goto out;
	}
	cap = list_first_entry(&cam->pending, struct capture, link);
	list_del(&cap->link);
	vb = &cap->buffer.vb2_buf;
	memcpy(vb2_plane_vaddr(vb, 0), cam->pixels, FRAME_SIZE);
	vb2_set_plane_payload(vb, 0, FRAME_SIZE);
	vb->timestamp = ktime_get_ns();
	cap->buffer.sequence = cam->sequence++;
	cap->buffer.field = V4L2_FIELD_NONE;
	vb2_buffer_done(vb, VB2_BUF_STATE_DONE);
	request_frame(cam);
out:
	spin_unlock_irqrestore(&cam->lock, flags);
}

static int setup(struct vb2_queue *q, unsigned int *count, unsigned int *planes,
		 unsigned int sizes[], struct device *devices[])
{
	if (*planes && (*planes != 1 || sizes[0] < FRAME_SIZE))
		return -EINVAL;
	*planes = 1;
	sizes[0] = FRAME_SIZE;
	return 0;
}

static void enqueue(struct vb2_buffer *vb)
{
	struct camera *cam = vb2_get_drv_priv(vb->vb2_queue);
	struct capture *cap = container_of(to_vb2_v4l2_buffer(vb),
					   struct capture, buffer);
	unsigned long flags;

	spin_lock_irqsave(&cam->lock, flags);
	list_add_tail(&cap->link, &cam->pending);
	request_frame(cam);
	spin_unlock_irqrestore(&cam->lock, flags);
}

static int start(struct vb2_queue *queue, unsigned int count)
{
	struct camera *cam = vb2_get_drv_priv(queue);
	unsigned long flags;

	spin_lock_irqsave(&cam->lock, flags);
	if (cam->removed) {
		vb2_queue_error(queue);
	} else {
		cam->sequence = 0;
		cam->streaming = true;
		request_frame(cam);
	}
	spin_unlock_irqrestore(&cam->lock, flags);
	return 0;
}

static void stop(struct vb2_queue *queue)
{
	struct camera *cam = vb2_get_drv_priv(queue);
	struct capture *cap, *next;
	unsigned long flags;

	spin_lock_irqsave(&cam->lock, flags);
	cam->streaming = false;
	/* A late completion must not cross a streamoff/streamon boundary. */
	cam->discard = cam->busy;
	list_for_each_entry_safe(cap, next, &cam->pending, link) {
		list_del(&cap->link);
		vb2_buffer_done(&cap->buffer.vb2_buf, VB2_BUF_STATE_ERROR);
	}
	spin_unlock_irqrestore(&cam->lock, flags);
}

static const struct vb2_ops queue_ops = {
	.queue_setup = setup,
	.buf_queue = enqueue,
	.start_streaming = start,
	.stop_streaming = stop,
};

static int querycap(struct file *file, void *priv, struct v4l2_capability *cap)
{
	strscpy(cap->driver, "kiln-camera");
	strscpy(cap->card, "Kiln browser camera");
	strscpy(cap->bus_info, "virtio:kiln-camera");
	return 0;
}

static int enum_fmt(struct file *file, void *priv, struct v4l2_fmtdesc *desc)
{
	if (desc->index)
		return -EINVAL;
	desc->pixelformat = V4L2_PIX_FMT_YUYV;
	return 0;
}

static int enum_size(struct file *file, void *priv, struct v4l2_frmsizeenum *s)
{
	if (s->index || s->pixel_format != V4L2_PIX_FMT_YUYV)
		return -EINVAL;
	s->type = V4L2_FRMSIZE_TYPE_DISCRETE;
	s->discrete.width = WIDTH;
	s->discrete.height = HEIGHT;
	return 0;
}

static int format(struct file *file, void *priv, struct v4l2_format *f)
{
	f->fmt.pix = (struct v4l2_pix_format) {
		.width = WIDTH,
		.height = HEIGHT,
		.pixelformat = V4L2_PIX_FMT_YUYV,
		.field = V4L2_FIELD_NONE,
		.bytesperline = WIDTH * 2,
		.sizeimage = FRAME_SIZE,
		.colorspace = V4L2_COLORSPACE_SMPTE170M,
		.quantization = V4L2_QUANTIZATION_LIM_RANGE,
	};
	return 0;
}

static int enum_input(struct file *file, void *priv, struct v4l2_input *input)
{
	if (input->index)
		return -EINVAL;
	input->type = V4L2_INPUT_TYPE_CAMERA;
	strscpy(input->name, "Browser camera");
	return 0;
}

static int get_input(struct file *file, void *priv, unsigned int *index)
{
	*index = 0;
	return 0;
}

static int set_input(struct file *file, void *priv, unsigned int index)
{
	return index ? -EINVAL : 0;
}

static const struct v4l2_ioctl_ops ioctls = {
	.vidioc_querycap = querycap,
	.vidioc_enum_fmt_vid_cap = enum_fmt,
	.vidioc_enum_framesizes = enum_size,
	.vidioc_g_fmt_vid_cap = format,
	.vidioc_s_fmt_vid_cap = format,
	.vidioc_try_fmt_vid_cap = format,
	.vidioc_enum_input = enum_input,
	.vidioc_g_input = get_input,
	.vidioc_s_input = set_input,
	.vidioc_reqbufs = vb2_ioctl_reqbufs,
	.vidioc_querybuf = vb2_ioctl_querybuf,
	.vidioc_qbuf = vb2_ioctl_qbuf,
	.vidioc_dqbuf = vb2_ioctl_dqbuf,
	.vidioc_streamon = vb2_ioctl_streamon,
	.vidioc_streamoff = vb2_ioctl_streamoff,
};

static const struct v4l2_file_operations fops = {
	.owner = THIS_MODULE,
	.open = v4l2_fh_open,
	.release = vb2_fop_release,
	.read = vb2_fop_read,
	.poll = vb2_fop_poll,
	.mmap = vb2_fop_mmap,
	.unlocked_ioctl = video_ioctl2,
};

static void release_camera(struct video_device *video)
{
	struct camera *cam = container_of(video, struct camera, video);

	kfree(cam->pixels);
	kfree(cam);
}

static int camera_probe(struct virtio_device *dev)
{
	struct camera *cam;
	struct vb2_queue *q;
	struct video_device *video;
	int ret;

	cam = kzalloc(sizeof(*cam), GFP_KERNEL);
	if (!cam)
		return -ENOMEM;
	cam->pixels = kzalloc(FRAME_SIZE, GFP_KERNEL);
	if (!cam->pixels) {
		kfree(cam);
		return -ENOMEM;
	}
	mutex_init(&cam->mutex);
	spin_lock_init(&cam->lock);
	INIT_LIST_HEAD(&cam->pending);
	dev->priv = cam;
	cam->vq = virtio_find_single_vq(dev, frame_ready, "frames");
	if (IS_ERR(cam->vq)) {
		ret = PTR_ERR(cam->vq);
		goto free;
	}
	ret = v4l2_device_register(&dev->dev, &cam->v4l2);
	if (ret)
		goto delete_queue;

	q = &cam->queue;
	q->type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
	q->io_modes = VB2_MMAP | VB2_READ;
	q->drv_priv = cam;
	q->buf_struct_size = sizeof(struct capture);
	q->ops = &queue_ops;
	q->mem_ops = &vb2_vmalloc_memops;
	q->timestamp_flags = V4L2_BUF_FLAG_TIMESTAMP_MONOTONIC;
	q->min_queued_buffers = 1;
	q->lock = &cam->mutex;
	q->dev = &dev->dev;
	ret = vb2_queue_init(q);
	if (ret)
		goto unregister;

	video = &cam->video;
	strscpy(video->name, "Kiln browser camera");
	video->device_caps = V4L2_CAP_VIDEO_CAPTURE | V4L2_CAP_READWRITE |
			     V4L2_CAP_STREAMING;
	video->v4l2_dev = &cam->v4l2;
	video->lock = &cam->mutex;
	video->queue = q;
	video->fops = &fops;
	video->ioctl_ops = &ioctls;
	video->release = release_camera;
	video_set_drvdata(video, cam);
	ret = video_register_device(video, VFL_TYPE_VIDEO, -1);
	if (!ret)
		return 0;
	vb2_queue_release(q);
unregister:
	v4l2_device_unregister(&cam->v4l2);
delete_queue:
	dev->config->del_vqs(dev);
free:
	dev->priv = NULL;
	release_camera(&cam->video);
	return ret;
}

static void camera_remove(struct virtio_device *dev)
{
	struct camera *cam = dev->priv;
	unsigned long flags;

	spin_lock_irqsave(&cam->lock, flags);
	cam->removed = true;
	cam->streaming = false;
	vb2_queue_error(&cam->queue);
	spin_unlock_irqrestore(&cam->lock, flags);
	virtio_reset_device(dev);
	dev->config->del_vqs(dev);
	dev->priv = NULL;
	v4l2_device_unregister(&cam->v4l2);
	vb2_video_unregister_device(&cam->video);
}

static const struct virtio_device_id ids[] = {
	{ KILN_CAMERA_ID, VIRTIO_DEV_ANY_ID },
	{}
};

static struct virtio_driver camera_driver = {
	.driver.name = "kiln-camera",
	.id_table = ids,
	.probe = camera_probe,
	.remove = camera_remove,
};
module_virtio_driver(camera_driver);
MODULE_LICENSE("GPL");
