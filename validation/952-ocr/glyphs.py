"""Exact connected-component lookup for a *fixed* synthetic typeface.

No order IDs, pending list or generator labels enter this module. Unsupported
font rasterization, clipping, extra characters and ambiguous shapes fail closed.
"""
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONT = Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc')
LABEL = '預約識別碼：'
HEX = '0123456789abcdef'


def shapes(band):
    # Green channel, common to both corners of the supported palettes.
    n, ids, stats, _ = cv2.connectedComponentsWithStats((band[:,:,1] < 100).astype('uint8'))
    for i in sorted(range(1,n),key=lambda k:stats[k,0]):
        x,y,w,h,_ = stats[i]
        mask = (ids[y:y+h,x:x+w] == i)
        yield (int(w),int(h),mask.tobytes())


def trim(pixels):
    g = int(pixels[0,pixels.shape[1]//2,1])
    x,y,w,h = cv2.boundingRect((pixels[:,:,1] < g-2).astype('uint8'))
    if not w or not h:
        return None
    return pixels[y:y+h,x:x+w]


@lru_cache(maxsize=72)
def calibration(size, background, weight):
    font = ImageFont.truetype(str(FONT.with_name(f'NotoSansCJK-{weight}.ttc')),size,index=3)
    def sample(text):
        image = Image.new('RGB',(720,60),background)
        ImageDraw.Draw(image).text((10,10),text,font=font,anchor='lt',fill='#131313')
        return cv2.cvtColor(np.asarray(image),cv2.COLOR_RGB2BGR)

    table = {}
    # The font shapes initial digits differently after CJK. Two 'f's form a ligature.
    for text,tokens in [(' '.join(HEX),HEX), (LABEL+HEX[:10],HEX[:10]), ('ff',['ff'])]:
        marks = list(shapes(sample(text)))[-len(tokens):]
        for mark,token in zip(marks,tokens,strict=True):
            if table.setdefault(mark,token) != token:
                raise ValueError('ambiguous font')
    prefix = sample(LABEL)
    return sample, table, list(shapes(prefix)), trim(prefix).shape[1]


def color(band):
    return tuple(int(i) for i in band[0,band.shape[1]//2,::-1])


def decode(band, side):
    background = color(band)
    if background[1] < 212 or (side and min(background) < 245):
        return None
    marks = list(shapes(band))
    actual = trim(band)
    solutions = []
    for size,weight in ((s,w) for s in range(28,37) for w in ('Regular','Bold')):
        render, table, prefix, width = calibration(size,background,weight)
        if marks[:len(prefix)] != prefix:
            continue
        code = ''.join(table.get(mark,'?') for mark in marks[len(prefix):])
        if len(code)!=10 or '?' in code:
            continue
        # Verify the whole rendered line including spacing. No nearest match.
        if np.array_equal(actual, trim(render(LABEL+code))):
            # Preserve the em width of the full-width colon for PaddleOCR.
            grey = cv2.cvtColor(actual[:,:width],cv2.COLOR_BGR2GRAY)
            plane = np.full((size+20,6*size+20),255,dtype=np.uint8)
            plane[10:10+grey.shape[0],11:11+width] = cv2.normalize(grey,None,0,255,cv2.NORM_MINMAX)
            label = cv2.cvtColor(plane,cv2.COLOR_GRAY2BGR)
            solutions.append((code, size, weight, label))
    return solutions[0] if len(solutions)==1 else None


def exact_reply(band, size, weight, text):
    render = calibration(size,color(band),weight)[0]
    return np.array_equal(trim(band),trim(render(text)))
