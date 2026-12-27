"""Deterministic, synthetic test fixtures only. No phone or screenshot input."""
from hashlib import sha256
from pathlib import Path
import json
from uuid import UUID
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONT = Path('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc')
FONT_SHA = 'b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a'
BOLD = FONT.with_name('NotoSansCJK-Bold.ttc')
BOLD_SHA = 'faa5f3656a78b2e2d450d27fe8382c778bc2b6bb5ea29c986664a6a435056ceb'
BLIND_SHA = '2efc4a91ce0e4777fff0f48afef56b16f1594a93d24912d18928b5ffc97399c2'
SUCCESS = ['預約成功', '已登記', '已幫您保留', '幫您安排好了']
NEGATIVE = ['wrong_landing', 'duplicate_quote', 'duplicate_original', 'collision',
            'short', 'long', 'unchanged', 'scrolling', 'ambiguous_frame',
            'cancelled', 'negative', 'blur', 'ordinary', 'self', 'no_frame',
            'truncated', 'legacy']
EXTRA = ['missing', 'uppercase', 'unknown', 'changed', 'no_tap', 'near',
         'cross_room', 'stale', 'wrong_label', 'weak', 'conflict', 'question']
PROSE = {'negative': '尚未預約成功', 'weak': '收到', 'conflict': '預約成功但請改期',
         'question': '預約成功嗎', 'ordinary': '預約成功'}


def examples(group):
    if group == 'blind':
        data = Path(__file__).with_name('blind.json').read_bytes()
        if sha256(data).hexdigest() != BLIND_SHA:
            raise ValueError('blind set changed')
        return json.loads(data)
    if group == 'dev':
        plan = [(3, i % 3, m) for i, m in enumerate(['ok'] * 10 + NEGATIVE)]
    elif group == 'mixed':
        plan = [(5,i,m) for i,m in enumerate(('ok','missing','weak','cancelled','ok'))]
        plan += [(10,i,'ok' if i in (7,4,1) else 'no_tap')
                 for i in (7,4,1,0,2,3,5,6,8,9)]
    elif group == 'variant':
        plan = [(3, i, mode) for mode in ('bold', 'scaled', 'different_color') for i in range(3)]
    elif group == 'stress':
        plan = [(3, i % 3, m) for i, m in enumerate(EXTRA)]
        plan += [(5, 0, 'ok'), (5, 4, 'ok'), (10, 7, 'ok'), (10, 4, 'ok'), (10, 1, 'ok')]
    else:
        raise ValueError('unknown suite')
    cases = []
    for i, (n, target, mode) in enumerate(plan):
        salt = f'{group}-{i}' if n == 3 else f'{group}-panel-{n}'
        codes = [sha256(f'952-{salt}-{j}'.encode()).hexdigest()[:10] for j in range(n)]
        order = sorted(range(n), key=lambda j: codes[j][::-1])
        mixed = group == 'mixed'
        cases.append(dict(mixed=mixed, id=f'{group[0].upper()}{i+1:02}', target=target, codes=codes,
                          order=order, size=32 if mixed else 28+i%9, shift=0 if mixed else i%13-6, dark=False if mixed else bool(i%2),
                          mode=mode, text=PROSE.get(mode, SUCCESS[i%4])))
    return cases


def origins(case):
    # Set up *all* mock provider-side events before reading any image. The fixed
    # ten-character test prefixes are preassigned, never inferred from OCR.
    codes = list(case['codes'])
    if case['mode']=='collision':
        codes.append(codes[case['target']])
    return [str(UUID(hex=code+sha256(f'lab-{code}-{i}'.encode()).hexdigest()[:22],version=4))
            for i,code in enumerate(codes)]


def render(case):
    """Return four BGR observations, simulated public inputs and a separate grading key."""
    codes, order, target = case['codes'], case['order'], case['target']
    n, mode, size = len(codes), case['mode'], case['size']
    font = ImageFont.truetype(str(BOLD if mode == "bold" else FONT), size, index=3)
    background = '#172331' if case['dark'] else '#a7c3e3'
    selected, other = codes[target], (target+1) % n
    landing = other if mode == 'wrong_landing' else target
    mixed = case.get('mixed', False)
    references = [v.replace('-','')[:10] for v in origins(case)]
    pending = list(references)
    if mixed and n==5:
        pending.remove(codes[3])
    elif mode in ('cancelled','stale'):
        pending.remove(selected)
    shown = {
        'short': selected[:-1], 'long': selected+'d', 'uppercase': 'FA'+selected[2:],
        'legacy': 'deadbeef-0100-4545-8425-000000000001', 'unknown': 'abcdef0123'
    }.get(mode, selected)
    point = [160, 110+target*186+case['shift']]
    if mode == 'no_tap':
        point = [0, 0]
    meta = dict(tap=point, sent=sorted(references), pending=sorted(pending), roomBefore='A',
                roomAfter='B' if mode == 'cross_room' else 'A')
    key = dict(expected=selected if mode in ('ok','bold','scaled','different_color') else None,
               mode=mode, rows=[])
    frames = []
    for side, indices in enumerate([range(n), order]):
        canvas = Image.new('RGB', (720, 186*n+128), background)
        draw = ImageDraw.Draw(canvas)
        draw.text((32, 18), '合成測試', font=font, anchor='lt', fill='#40546d')
        for position, idx in enumerate(indices):
            x = 184 if side or mode == 'self' else 42
            y = 80+position*186+case['shift']
            box = (x, y, x+496, y+132)
            highlighted = side and (idx == landing or (mode == 'ambiguous_frame' and idx == other))
            if highlighted and mode != 'no_frame':
                draw.rounded_rectangle((x-7, y-7, x+503, y+139), 21, fill='#ffb01f')
            fill = '#ffffff' if side else '#82ea93'
            if mode == 'different_color' and not side:
                fill = '#81e993'
            if mode == 'ordinary' and not side and idx == target:
                fill = '#dedede'
            draw.rounded_rectangle(box, 14, fill=fill)
            ref = shown if idx == target else codes[idx]
            if idx == other and mode == ('duplicate_original' if side else 'duplicate_quote'):
                ref = selected
            if side and idx == target and mode == 'near':
                ref = selected[:-1] + ('0' if selected[-1] != '0' else '1')
            label = '預約資料碼：' if mode == 'wrong_label' and idx == target else '預約識別碼：'
            draw.text((x+22, y+20), label+ref, font=font, anchor='lt', fill='#131313')
            if idx == target and mode == 'truncated':
                end = int(font.getlength(label+ref))+x+22
                draw.rectangle((end-10, y+8, x+492, y+62), fill=fill)
            if not side:
                reply = case['text'] if idx == target else '預約成功'
                if mixed:
                    good = (0,1,3,4) if n == 5 else (7,4,1)
                    reply = '已登記' if idx in good else '收到'
                draw.text((x+22, y+79), reply, font=font, anchor='lt', fill='#131313')
            else:
                draw.rounded_rectangle((x+22, y+84, x+305, y+104), 4, fill='#d9d9d9')
            key['rows'].append(dict(side=side, box=[x,y,497,133], reference=ref,
                                    target=idx == target, header=[x+10,y+10,477,size+20]))
        img = cv2.cvtColor(np.asarray(canvas), cv2.COLOR_RGB2BGR)
        if mode == 'scaled':
            small = cv2.resize(img, None, fx=.91, fy=.91, interpolation=cv2.INTER_AREA)
            img = cv2.resize(small,(img.shape[1],img.shape[0]))
        if mode == 'blur':
            img = cv2.GaussianBlur(img, (23,23), 6)
        frames.extend([img, img.copy()])
    if mode == 'unchanged':
        frames[2:] = [img.copy() for img in frames[:2]]
    elif mode in ('changed','scrolling'):
        at = 1 if mode == 'changed' else 3
        frames[at] = np.roll(frames[at], 9, axis=0)
    elif mode == 'missing':
        frames[3] = None
    return frames, meta, key
