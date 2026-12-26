# 生成主屏幕图标：靛蓝底，一笔白色曲线，末端一个黄点。
# 需要 Pillow（pip install pillow）。图标已经生成好放在 public/icons，想换样子再跑这个脚本。
import math
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "icons")


def make(size, name, rounded):
    scale = 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    bg = (67, 56, 202, 255)
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=bg)
    else:
        d.rectangle([0, 0, S, S], fill=bg)
    # 曲线留在中间 60% 的范围里，系统把图标裁成圆角或圆形时不会被切到
    half = S * 0.0275
    n = 1500
    last = None
    for i in range(n + 1):
        t = i / n
        x = (0.24 + 0.52 * t) * S
        y = (0.5 - 0.16 * math.sin(t * math.pi * 2.0) - 0.07 * math.sin(t * math.pi * 5.0) * (1 - t)) * S
        d.ellipse([x - half, y - half, x + half, y + half], fill=(255, 255, 255, 255))
        last = (x, y)
    x, y = last
    r = S * 0.045
    d.ellipse([x - r, y - r, x + r, y + r], fill=(253, 224, 71, 255))
    img = img.resize((size, size), Image.LANCZOS)
    if not rounded:
        img = img.convert("RGB")
    img.save(os.path.join(OUT, name))


os.makedirs(OUT, exist_ok=True)
make(512, "icon-512.png", True)
make(192, "icon-192.png", True)
make(512, "icon-maskable-512.png", False)
make(180, "apple-touch-icon.png", False)
