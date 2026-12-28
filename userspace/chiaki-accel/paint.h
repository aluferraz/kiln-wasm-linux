#pragma once

#include <QByteArray>
#include <QPaintDevice>
#include <memory>

// One recording per QPainter begin/end pair. Coordinates are logical pixels.
class KilnPaintDevice final : public QPaintDevice
{
public:
    KilnPaintDevice(int width, int height);
    ~KilnPaintDevice() override;
    QPaintEngine *paintEngine() const override;
    QByteArray commands() const;

protected:
    int metric(PaintDeviceMetric metric) const override;

private:
    class Engine;
    std::unique_ptr<Engine> engine;
    QSize size;
};
