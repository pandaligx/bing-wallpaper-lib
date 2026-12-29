/*
 * Optional local video decoder for Bing Wallpaper Library.
 * SPDX-License-Identifier: LGPL-2.1-or-later
 *
 * A session has one owning worker. It borrows an existing read-only handle.
 * There is no path, URL, audio output, shell command or registry interface.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <errno.h>
#include <stdint.h>
#include <limits.h>
#include <string.h>
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/imgutils.h>
#include <libswscale/swscale.h>

#define PUBLIC __declspec(dllexport)
#define MAX_AREA (8192LL * 4320)
#define IO_SIZE 65536
#define LIMIT_BYTES (1024LL * 1024 * 1024)
#define TIMEOUT 12000ULL

typedef struct {
    const uint8_t *pixels;
    uint32_t width, height, stride, hardware;
    int64_t pts_ms, step_ms, duration_ms;
} BwlPicture;

typedef struct {
    HANDLE file;
    int64_t length;
    ULONGLONG deadline;
    AVFormatContext *fmt;
    AVIOContext *io;
    AVCodecContext *decoder;
    AVPacket *packet;
    AVFrame *frame, *mapped, *rgb;
    SwsContext *scaler;
    int stream, draining, width, height, hardware;
    int64_t fallback_step;
} BwlSession;

static int expired(void *opaque) {
    BwlSession *s = opaque;
    return GetTickCount64() > s->deadline;
}
static int read_data(void *opaque, uint8_t *bytes, int count) {
    BwlSession *s = opaque;
    DWORD received = 0;
    if (expired(opaque)) return AVERROR_EXIT;
    if (count <= 0 || !ReadFile(s->file, bytes, (DWORD)count, &received, NULL))
        return AVERROR(EIO);
    return received ? (int)received : AVERROR_EOF;
}
static int64_t move_to(void *opaque, int64_t offset, int mode) {
    BwlSession *s = opaque;
    LARGE_INTEGER target, cursor;
    mode &= ~AVSEEK_FORCE;
    if (mode == AVSEEK_SIZE) return s->length;
    if (mode != SEEK_SET && mode != SEEK_CUR && mode != SEEK_END) return AVERROR(EINVAL);
    if (offset < -s->length || offset > s->length) return AVERROR(EINVAL);
    target.QuadPart = offset;
    if (!SetFilePointerEx(s->file, target, &cursor, (DWORD)mode)) return AVERROR(EIO);
    return cursor.QuadPart;
}
static int reject_external(AVFormatContext *context, AVIOContext **io, const char *url,
                           int flags, AVDictionary **options) {
    (void)context; (void)io; (void)url; (void)flags; (void)options;
    return AVERROR(EACCES);
}
PUBLIC void bwl_close(BwlSession *s) {
    if (!s) return;
    sws_freeContext(s->scaler);
    av_frame_free(&s->rgb);
    av_frame_free(&s->mapped);
    av_frame_free(&s->frame);
    av_packet_free(&s->packet);
    avcodec_free_context(&s->decoder);
    avformat_close_input(&s->fmt);
    if (s->io) av_freep(&s->io->buffer);
    avio_context_free(&s->io);
    av_free(s);
}
static enum AVPixelFormat device_format(AVCodecContext *codec, const enum AVPixelFormat *formats) {
    if (codec->hw_device_ctx) {
        for (const enum AVPixelFormat *p = formats; *p != AV_PIX_FMT_NONE; ++p)
            if (*p == AV_PIX_FMT_D3D11) return *p;
    }
    return avcodec_default_get_format(codec, formats);
}
static int valid_size(int w, int h) {
    return w >= 32 && h >= 32 && w <= 8192 && h <= 8192 && (int64_t)w * h <= MAX_AREA;
}
static int init(BwlSession *s, int hardware, int max_w, int max_h) {
    LARGE_INTEGER length;
    if (GetFileType(s->file) != FILE_TYPE_DISK || !GetFileSizeEx(s->file, &length) ||
        length.QuadPart < 32 || length.QuadPart > LIMIT_BYTES) return -1;
    s->length = length.QuadPart;
    if (move_to(s, 0, SEEK_SET) != 0) return -1;
    uint8_t *buf = av_malloc(IO_SIZE);
    if (!buf) return -2;
    s->io = avio_alloc_context(buf, IO_SIZE, 0, s, read_data, NULL, move_to);
    if (!s->io) { av_free(buf); return -2; }
    s->fmt = avformat_alloc_context();
    if (!s->fmt) return -2;
    s->fmt->pb = s->io;
    s->fmt->max_streams = 16;
    s->fmt->max_index_size = 32U * 1024 * 1024;
    s->fmt->flags |= AVFMT_FLAG_CUSTOM_IO;
    s->fmt->io_open = reject_external;
    s->fmt->interrupt_callback.callback = expired;
    s->fmt->interrupt_callback.opaque = s;
    const AVInputFormat *mp4 = av_find_input_format("mov");
    if (!mp4 || avformat_open_input(&s->fmt, NULL, mp4, NULL) < 0) return -3;
    const AVCodec *codec = NULL;
    s->stream = av_find_best_stream(s->fmt, AVMEDIA_TYPE_VIDEO, -1, -1, &codec, 0);
    if (s->stream < 0 || !codec) return -4;
    for (unsigned i = 0; i < s->fmt->nb_streams; ++i)
        if ((int)i != s->stream) s->fmt->streams[i]->discard = AVDISCARD_ALL;
    AVStream *stream = s->fmt->streams[s->stream];
    AVCodecParameters *params = stream->codecpar;
    if (!valid_size(params->width, params->height) ||
        (stream->disposition & AV_DISPOSITION_ATTACHED_PIC) ||
        (codec->id != AV_CODEC_ID_H264 && codec->id != AV_CODEC_ID_HEVC &&
         codec->id != AV_CODEC_ID_VP9)) return -5;
    s->decoder = avcodec_alloc_context3(codec);
    if (!s->decoder || avcodec_parameters_to_context(s->decoder, params) < 0) return -6;
    s->decoder->pkt_timebase = stream->time_base;
    s->decoder->max_pixels = MAX_AREA;
    s->decoder->thread_count = 4;
    if (hardware && av_hwdevice_ctx_create(&s->decoder->hw_device_ctx, AV_HWDEVICE_TYPE_D3D11VA,
                                           NULL, NULL, 0) >= 0) {
        s->decoder->get_format = device_format;
        s->decoder->thread_count = 1;
    }
    if (avcodec_open2(s->decoder, codec, NULL) < 0) return -7;
    s->packet = av_packet_alloc();
    s->frame = av_frame_alloc();
    s->mapped = av_frame_alloc();
    s->rgb = av_frame_alloc();
    if (!s->packet || !s->frame || !s->mapped || !s->rgb) return -8;
    AVRational rate = stream->avg_frame_rate;
    s->fallback_step = rate.num > 0 && rate.den > 0 ?
        av_rescale(1000, rate.den, rate.num) : 33;
    if (s->fallback_step < 4 || s->fallback_step > 1000) s->fallback_step = 33;
    s->width = params->width;
    s->height = params->height;
    // Scale down to fill the destination. Preserve enough rows and columns
    // for a center crop on monitors with a different aspect ratio.
    if (valid_size(max_w, max_h) && max_w < s->width && max_h < s->height) {
        const double ratio = FFMAX((double)max_w / s->width, (double)max_h / s->height);
        s->width = (int)(s->width * ratio + 0.5);
        s->height = (int)(s->height * ratio + 0.5);
    }
    s->rgb->format = AV_PIX_FMT_BGRA;
    s->rgb->width = s->width;
    s->rgb->height = s->height;
    int rc = av_frame_get_buffer(s->rgb, 32);
    if (rc < 0) return rc;
    // Consumers use the complete stride. Initialize the padding on odd-width frames.
    if (s->rgb->linesize[0] > s->width * 4)
        memset(s->rgb->data[0], 0, (size_t)s->rgb->linesize[0] * (size_t)s->height);
    return 0;
}
PUBLIC BwlSession *bwl_open(HANDLE file, int hardware, int max_width, int max_height) {
    BwlSession *s = av_mallocz(sizeof(*s));
    if (!s) return NULL;
    s->file = file;
    s->deadline = GetTickCount64() + TIMEOUT;
    if (init(s, hardware, max_width, max_height) < 0) {
        bwl_close(s);
        return NULL;
    }
    return s;
}
static int packet(BwlSession *s) {
    for (int i = 0; i < 256; ++i) {
        int rc = av_read_frame(s->fmt, s->packet);
        if (rc == AVERROR_EOF) {
            s->draining = 1;
            return avcodec_send_packet(s->decoder, NULL);
        }
        if (rc < 0) return rc;
        const int wanted = s->packet->stream_index == s->stream;
        if (wanted) rc = avcodec_send_packet(s->decoder, s->packet);
        av_packet_unref(s->packet);
        if (wanted) return rc;
    }
    return AVERROR_INVALIDDATA;
}
PUBLIC int bwl_rewind(BwlSession *s) {
    if (!s) return -1;
    s->deadline = GetTickCount64() + TIMEOUT;
    AVStream *track = s->fmt->streams[s->stream];
    const int64_t start = track->start_time == AV_NOPTS_VALUE ? 0 : track->start_time;
    if (av_seek_frame(s->fmt, s->stream, start, AVSEEK_FLAG_BACKWARD) < 0) return -1;
    avcodec_flush_buffers(s->decoder);
    s->draining = 0;
    return 0;
}
static int output(BwlSession *s, BwlPicture *picture) {
    AVFrame *src = s->frame;
    int hardware = src->format == AV_PIX_FMT_D3D11;
    if (!valid_size(src->width,src->height)) return -9;
    if (hardware) {
        av_frame_unref(s->mapped);
        if (av_hwframe_transfer_data(s->mapped,src,0) < 0) return -10;
        src = s->mapped;
    }
    if (src->format < 0 || !valid_size(src->width, src->height)) return -9;
    s->scaler = sws_getCachedContext(s->scaler, src->width, src->height, src->format,
        s->width, s->height, AV_PIX_FMT_BGRA, SWS_BILINEAR, NULL, NULL, NULL);
    if (!s->scaler) return -11;
    const int *colors = sws_getCoefficients(s->frame->colorspace == AVCOL_SPC_BT709 ||
        (s->frame->colorspace == AVCOL_SPC_UNSPECIFIED && src->height >= 720) ?
        SWS_CS_ITU709 : SWS_CS_DEFAULT);
    if (sws_setColorspaceDetails(s->scaler, colors, s->frame->color_range == AVCOL_RANGE_JPEG,
                                   colors, 1, 0, 1<<16, 1<<16) < 0) return -12;
    if (sws_scale(s->scaler, (const uint8_t *const *)src->data, src->linesize, 0, src->height,
                  s->rgb->data, s->rgb->linesize) != s->height) return -13;
    picture->pixels = s->rgb->data[0];
    picture->width = (uint32_t)s->width;
    picture->height = (uint32_t)s->height;
    picture->stride = (uint32_t)s->rgb->linesize[0];
    picture->hardware = (uint32_t)hardware;
    AVStream *track=s->fmt->streams[s->stream];
    AVRational millis = {1,1000};
    const int64_t pts = s->frame->best_effort_timestamp;
    picture->pts_ms = pts == AV_NOPTS_VALUE ? -1 : av_rescale_q(pts,track->time_base,millis);
    picture->step_ms = s->frame->duration > 0 ?
        av_rescale_q(s->frame->duration,track->time_base,millis) : s->fallback_step;
    picture->duration_ms = track->duration > 0 ?
        av_rescale_q(track->duration,track->time_base,millis) : 0;
    return 1;
}
// 1 = one BGRA frame, valid until the next call. 0 = end of stream.
PUBLIC int bwl_next(BwlSession *s, BwlPicture *picture) {
    if (!s || !picture) return -1;
    s->deadline = GetTickCount64() + TIMEOUT;
    for (int i = 0; i < 512; ++i) {
        int rc = avcodec_receive_frame(s->decoder, s->frame);
        if (rc == AVERROR_EOF) return 0;
        if (rc == AVERROR(EAGAIN) && !s->draining) {
            rc=packet(s);
            if (rc < 0) return rc;
        } else if (rc < 0) return rc;
        else {
            rc=output(s,picture);
            av_frame_unref(s->frame);
            return rc;
        }
    }
    return -14;
}
