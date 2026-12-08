#!/usr/bin/env python3
"""合成 Agent Notify 的三种提示音（只用 Python 标准库，结果可复现）。

    python3 sounds/make_sounds.py        # 生成 sounds/*.aiff

音色：正弦基频 + 少量 2、3、4.2 倍泛音（类似钟琴），起音 4ms、指数衰减，避免爆音。
  Done     上行大三和弦琶音 C6 → E6 → G6，最后一个音延长   —— 明亮、"完成了"
  Waiting  两声 A5 轻敲                                     —— 像敲门，"需要你"
  Error    下行 E5 → C5，偏柔和的低音                       —— 提醒但不刺耳
"""
import math
import os
import struct
import subprocess
import tempfile
import wave

RATE = 44100
HERE = os.path.dirname(os.path.abspath(__file__))

C5, E5, A5, C6, E6, G6 = 523.25, 659.25, 880.0, 1046.5, 1318.5, 1568.0


def tone(freq, dur, decay, partials=((1, 1.0), (2, 0.28), (3, 0.08), (4.2, 0.05))):
    n = int(RATE * dur)
    out = []
    for i in range(n):
        t = i / RATE
        attack = min(1.0, t / 0.004)
        env = attack * math.exp(-t / decay)
        s = sum(a * math.sin(2 * math.pi * freq * m * t) * math.exp(-t * (m - 1) * 3)
                for m, a in partials)
        out.append(env * s)
    return out


def mix(notes, total):
    """notes: [(开始秒, 样本列表, 音量)]"""
    buf = [0.0] * int(RATE * total)
    for start, samples, gain in notes:
        off = int(RATE * start)
        for i, v in enumerate(samples):
            if off + i < len(buf):
                buf[off + i] += v * gain
    peak = max(abs(x) for x in buf) or 1.0
    norm = 0.72 / peak  # 留出余量，音量与系统音效接近
    fade = int(RATE * 0.03)
    for i in range(fade):  # 结尾 30ms 淡出
        buf[-1 - i] *= i / fade
    return [x * norm for x in buf]


def write_aiff(name, samples):
    """先写 WAV（标准库 wave 一直可用），再用 macOS 自带的 afconvert 转为 AIFF。"""
    path = os.path.join(HERE, name + ".aiff")
    fd, wav = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    w = wave.open(wav, "wb")
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(RATE)
    w.writeframes(b"".join(struct.pack("<h", int(max(-1, min(1, s)) * 32767)) for s in samples))
    w.close()
    subprocess.check_call(["/usr/bin/afconvert", "-f", "AIFF", "-d", "BEI16", wav, path])
    os.remove(wav)
    print("wrote", path)


def main():
    write_aiff("AgentNotify-Done", mix([
        (0.00, tone(C6, 0.35, 0.16), 0.80),
        (0.09, tone(E6, 0.35, 0.16), 0.75),
        (0.18, tone(G6, 0.70, 0.32), 0.85),
    ], 0.95))
    write_aiff("AgentNotify-Waiting", mix([
        (0.00, tone(A5, 0.22, 0.07), 1.0),
        (0.16, tone(A5, 0.40, 0.12), 0.9),
    ], 0.62))
    write_aiff("AgentNotify-Error", mix([
        (0.00, tone(E5, 0.30, 0.12, ((1, 1.0), (2, 0.15))), 0.9),
        (0.17, tone(C5, 0.55, 0.22, ((1, 1.0), (2, 0.15))), 1.0),
    ], 0.80))


if __name__ == "__main__":
    main()
