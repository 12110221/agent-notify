#!/usr/bin/env python3
"""把 sounds/*.aiff 画成 README 里的波形图 docs/images/sounds.png（需要 Pillow 和 macOS 的 afconvert）。"""
import os
import struct
import subprocess
import tempfile
import wave

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
ITEMS = [
    ("AgentNotify-Done", "完成", "C6 → E6 → G6 上行琶音", (52, 168, 83)),
    ("AgentNotify-Waiting", "等待确认", "A5 两声轻敲", (230, 145, 30)),
    ("AgentNotify-Error", "出错", "E5 → C5 下行", (217, 72, 65)),
]
S = 2                      # Retina 倍率
W, ROW, PAD = 460 * S, 92 * S, 18 * S
LABEL_W = 190 * S


def samples(name):
    fd, wav = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    subprocess.check_call(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16",
                           os.path.join(ROOT, "sounds", name + ".aiff"), wav])
    w = wave.open(wav)
    data = w.readframes(w.getnframes())
    rate = w.getframerate()
    w.close()
    os.remove(wav)
    return [v / 32768 for v in struct.unpack("<%dh" % (len(data) // 2), data)], rate


def font(size, bold=False):
    for p in ("/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Medium.ttc"):
        if os.path.exists(p):
            return ImageFont.truetype(p, size * S, index=(1 if bold else 0) if p.endswith(".ttc") else 0)
    return ImageFont.load_default()


def main():
    longest = max(len(samples(n)[0]) for n, *_ in ITEMS)
    img = Image.new("RGB", (W, PAD * 2 + ROW * len(ITEMS)), (250, 250, 252))
    d = ImageDraw.Draw(img)
    plot_w = W - LABEL_W - PAD * 2 - 16 * S
    for i, (name, label, desc, color) in enumerate(ITEMS):
        data, rate = samples(name)
        top = PAD + i * ROW
        mid = top + ROW // 2
        d.rounded_rectangle([PAD, top + 6 * S, W - PAD, top + ROW - 6 * S], radius=12 * S, fill=(255, 255, 255),
                            outline=(228, 228, 234), width=S)
        d.text((PAD + 14 * S, mid - 20 * S), label, fill=(29, 29, 31), font=font(15, True))
        d.text((PAD + 14 * S, mid + 3 * S), "%s · %.2fs" % (desc, len(data) / rate), fill=(120, 120, 128),
               font=font(10))
        x0 = PAD + LABEL_W
        d.line([(x0, top + 16 * S), (x0, top + ROW - 16 * S)], fill=(236, 236, 240), width=S)
        x0 += 10 * S
        cols = int((plot_w - 10 * S) * len(data) / longest)
        step = max(1, len(data) // cols)
        amp = (ROW // 2 - 16 * S)
        for c in range(cols):
            chunk = data[c * step:(c + 1) * step] or [0]
            h = int(max(abs(v) for v in chunk) / 0.72 * amp)
            if h < 1:
                continue
            d.line([(x0 + c, mid - h), (x0 + c, mid + h)], fill=color)
    out = os.path.join(ROOT, "docs", "images", "sounds.png")
    img.save(out, optimize=True)
    print("wrote", os.path.normpath(out), img.size)


if __name__ == "__main__":
    main()
