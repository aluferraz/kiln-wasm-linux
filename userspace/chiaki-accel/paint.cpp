#include "paint.h"

#include <QBuffer>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPaintEngine>
#include <QPainterPath>

namespace {
QString color(const QColor &c)
{
    // CSS orders the alpha byte last, unlike QColor::HexArgb.
    return c.name() + QString::number(256 + c.alpha(), 16).right(2);
}

QString pathData(const QPainterPath &path)
{
    QString d;
    QPointF start;
    for (int i = 0; i < path.elementCount(); ++i) {
        const auto e = path.elementAt(i);
        switch (e.type) {
        case QPainterPath::MoveToElement:
            start = e;
            d += 'M';
            break;
        case QPainterPath::LineToElement: d += 'L'; break;
        case QPainterPath::CurveToElement: d += 'C'; break;
        case QPainterPath::CurveToDataElement: d += ' '; break;
        }
        d += QString::number(e.x, 'g', 10) + ',' + QString::number(e.y, 'g', 10);
        if (i && start == QPointF(e) && !e.isMoveTo()
            && (i + 1 == path.elementCount() || path.elementAt(i + 1).isMoveTo()))
            d += 'Z';
    }
    return d;
}

void bounds(QJsonObject &cmd, const QRectF &r)
{
    cmd["x"] = r.x();
    cmd["y"] = r.y();
    cmd["w"] = r.width();
    cmd["h"] = r.height();
}
}

class KilnPaintDevice::Engine final : public QPaintEngine
{
public:
    Engine() : QPaintEngine(PrimitiveTransform | PixmapTransform | AlphaBlend
                            | PainterPaths | Antialiasing | ConstantOpacity) {}

    Type type() const override { return User; }
    bool begin(QPaintDevice *) override
    {
        list = {};
        return true;
    }
    bool end() override { return true; }
    void updateState(const QPaintEngineState &) override {}

    QJsonObject command(const QString &op) const
    {
        const auto m = state->transform();
        QJsonArray clips;
        if (!systemClip().isEmpty()) {
            QPainterPath clip;
            clip.addRegion(systemClip());
            clips.append(pathData(clip));
        }
        // QPainter reconstructs the effective clip across saves, restores
        // and intersections. Freeze it before replaying the local transform.
        Qt::FillRule rule = Qt::WindingFill;
        if (painter()->hasClipping()) {
            const auto localClip = painter()->clipPath();
            rule = localClip.fillRule();
            clips.append(pathData(m.map(localClip)));
        }
        return {{"op", op}, {"alpha", state->opacity()}, {"clips", clips},
                {"clipRule", rule == Qt::OddEvenFill ? "evenodd" : "nonzero"},
                {"m", QJsonArray{m.m11(), m.m12(), m.m21(), m.m22(), m.dx(), m.dy()}}};
    }

    QJsonObject shape(const QString &op) const
    {
        auto cmd = command(op);
        const auto brush = state->brush();
        const auto pen = state->pen();
        cmd["fill"] = brush.style() == Qt::NoBrush ? QJsonValue() : QJsonValue(color(brush.color()));
        cmd["stroke"] = pen.style() == Qt::NoPen ? QJsonValue() : QJsonValue(color(pen.color()));
        cmd["width"] = pen.widthF() ? pen.widthF() : 1;
        return cmd;
    }

    void drawRects(const QRectF *rects, int count) override
    {
        auto cmd = shape("rect");
        for (int i = 0; i < count; ++i) {
            bounds(cmd, rects[i]);
            list.append(cmd);
        }
    }
    void drawRects(const QRect *rects, int count) override
    {
        for (int i = 0; i < count; ++i) {
            QRectF r(rects[i]);
            drawRects(&r, 1);
        }
    }

    void drawPath(const QPainterPath &path) override
    {
        recordPath(path, true);
    }

    void drawPolygon(const QPointF *points, int count, PolygonDrawMode mode) override
    {
        if (!count)
            return;
        QPainterPath path(points[0]);
        for (int i = 1; i < count; ++i)
            path.lineTo(points[i]);
        if (mode != PolylineMode)
            path.closeSubpath();
        if (mode == WindingMode)
            path.setFillRule(Qt::WindingFill);
        recordPath(path, mode != PolylineMode);
    }

    void recordPath(const QPainterPath &path, bool fill)
    {
        auto cmd = shape("path");
        if (!fill)
            cmd["fill"] = QJsonValue();
        cmd["d"] = pathData(path);
        cmd["rule"] = path.fillRule() == Qt::OddEvenFill ? "evenodd" : "nonzero";
        list.append(cmd);
    }

    void drawTextItem(const QPointF &p, const QTextItem &item) override
    {
        // Qt Quick also sends pre-shaped glyph runs with no source string.
        // Let Qt turn these into outlines so glyph indices stay font-local.
        if (item.text().isEmpty()) {
            QPaintEngine::drawTextItem(p, item);
            return;
        }
        const auto font = item.font();
        const auto px = font.pixelSize() > 0 ? font.pixelSize() :
                        font.pointSizeF() * paintDevice()->logicalDpiY() / 72;
        auto cmd = command("text");
        cmd["x"] = p.x();
        cmd["y"] = p.y();
        cmd["text"] = item.text();
        cmd["font"] = QString("%1%2 %3px \"%4\", sans-serif")
                        .arg(font.italic() ? "italic " : "").arg(int(font.weight()))
                        .arg(px).arg(font.family().replace('"', "\\\""));
        cmd["fill"] = color(state->pen().color());
        list.append(cmd);
    }

    void drawImage(const QRectF &target, const QImage &image, const QRectF &src,
                   Qt::ImageConversionFlags) override
    {
        // Reuse encoded static icons across damage updates. QImage changes
        // its cache key whenever its storage changes.
        static thread_local QHash<qint64,QString> cache;
        static thread_local qsizetype retained=0;
        const auto key=image.cacheKey();
        QString url=cache.value(key);
        if(url.isEmpty()){
        QBuffer png;
        if (!png.open(QIODevice::WriteOnly) || !image.save(&png, "PNG"))
            return;
        url = "data:image/png;base64," + QString::fromLatin1(png.data().toBase64());
        if(retained+url.size()>2097152 || cache.size()>=128){cache.clear();retained=0;}
        if(url.size()<524288){cache.insert(key,url);retained+=url.size();}
        }
        auto cmd = command("image");
        bounds(cmd, target);
        cmd["sx"] = src.x();
        cmd["sy"] = src.y();
        cmd["sw"] = src.width();
        cmd["sh"] = src.height();
        cmd["src"] = url;
        list.append(cmd);
    }

    void drawPixmap(const QRectF &target, const QPixmap &pixmap, const QRectF &src) override
    {
        drawImage(target, pixmap.toImage(), src, Qt::AutoColor);
    }

    QJsonArray list;
};

KilnPaintDevice::KilnPaintDevice(int width, int height)
    : engine(std::make_unique<Engine>()), size(width, height) {}

KilnPaintDevice::~KilnPaintDevice() = default;

QPaintEngine *KilnPaintDevice::paintEngine() const { return engine.get(); }

QByteArray KilnPaintDevice::commands() const
{
    return QJsonDocument(engine->list).toJson(QJsonDocument::Compact);
}

int KilnPaintDevice::metric(PaintDeviceMetric metric) const
{
    switch (metric) {
    case PdmWidth: return size.width();
    case PdmHeight: return size.height();
    case PdmWidthMM: return qRound(size.width() * 25.4 / 96);
    case PdmHeightMM: return qRound(size.height() * 25.4 / 96);
    case PdmDepth: return 32;
    case PdmNumColors: return 0;
    case PdmDevicePixelRatio: return 1;
    case PdmDevicePixelRatioScaled: return devicePixelRatioFScale();
    case PdmDevicePixelRatioF_EncodedA:
    case PdmDevicePixelRatioF_EncodedB: return encodeMetricF(metric, 1);
    default: return 96;
    }
}
