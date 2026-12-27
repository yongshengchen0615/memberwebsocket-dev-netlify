"""Offline recognizer for the lab's synthetic panels. Never authorizes a booking."""
import os
os.environ.update(OMP_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1', FLAGS_use_mkldnn='0')
from hashlib import sha256
import json
from glyphs import decode, exact_reply, LABEL

import cv2
import numpy as np

cv2.setNumThreads(1)
MODEL = '682f20538d8c086cb2128e5cfac775e6c4904e85'
FILES = {
    'config.json':'6df1587ae056f0b987125fc894b17f62ae3a12644fa2488d108f19377da9c1a8',
    'inference.json':'24587345250c7332d0fc6f9a44e794d078cdaeb64c302fef906f325619de2569',
    'inference.pdiparams':'2460da90875937c94db97eba74ae3d9e5d4c4c57c42f1f41531c09a26bcc771a',
}
SUCCESS = frozenset(('預約成功','已登記','已幫您保留','幫您安排好了'))


class Reader:
    def __init__(self, root):
        for name, digest in FILES.items():
            if sha256((root / name).read_bytes()).hexdigest() != digest:
                raise ValueError('incorrect model file: '+name)
        from paddle import inference
        cfg = inference.Config(str(root/'inference.json'), str(root/'inference.pdiparams'))
        cfg.disable_gpu()
        cfg.set_cpu_math_library_num_threads(1)
        cfg.disable_mkldnn()
        cfg.disable_glog_info()
        self.model = inference.create_predictor(cfg)
        self.x = self.model.get_input_handle(self.model.get_input_names()[0])
        self.y = self.model.get_output_handle(self.model.get_output_names()[0])
        params = json.loads((root/'config.json').read_text())
        self.alphabet = [''] + params['PostProcess']['character_dict'] + [' ']

    def read(self, img):
        # PaddleOCR RecResizeImg + greedy CTC. No character whitelist at decoding.
        w = int(np.ceil(img.shape[1]*48/img.shape[0]))
        pixels = cv2.resize(img,(w,48)).astype(np.float32)
        batch = np.zeros((1,3,48,max(320,w)), np.float32)
        batch[0,:,:,:w] = pixels.transpose(2,0,1)/127.5-1
        self.x.reshape(batch.shape)
        self.x.copy_from_cpu(batch)
        self.model.run()
        logits = self.y.copy_to_cpu()[0]
        if logits.shape[1] != len(self.alphabet) or not np.isfinite(logits).all():
            raise ValueError('invalid output')
        ids = logits.argmax(axis=1)
        pick = (ids != 0) & np.r_[True, ids[1:] != ids[:-1]]
        confidence = logits.max(axis=1)[pick]
        return dict(text=''.join(self.alphabet[i] for i in ids[pick]),
                    mean=float(confidence.mean()) if confidence.size else 0.,
                    lowest=float(confidence.min()) if confidence.size else 0.)


def crop(img, box):
    x,y,w,h = box
    return img[y:y+h,x:x+w]


def components(mask):
    stats = cv2.connectedComponentsWithStats(mask)[2][1:]
    return sorted(([int(i) for i in r[:4]] for r in stats if r[4]>4000), key=lambda b:b[1])


def rows(frame, side):
    # Supported lab layout: incoming on the left, outgoing on the right.
    mask = (cv2.inRange(frame,(245,245,245),(255,255,255)) if side else
            cv2.inRange(frame,(120,212,105),(170,255,155)))
    return components(mask)


def line(frame, rect):
    """Find the entire ink extent inside a bubble band. Keep missing edges invalid."""
    x,y,w,h = rect
    grey = cv2.cvtColor(crop(frame,rect),cv2.COLOR_BGR2GRAY)
    left,top,width,height = cv2.boundingRect((grey < 115).astype('uint8'))
    if min(left,top,w-left-width,h-top-height) < 4 or height < 20 or height > 42:
        return None
    area = grey[top:top+height, left:left+width]
    if cv2.Laplacian(area,cv2.CV_64F).var() < 300:
        return None
    # Normalize the green and white backgrounds independently, keeping all glyphs.
    norm = cv2.normalize(grey,None,0,255,cv2.NORM_MINMAX)
    ink = norm[top:top+height, left:left+width]
    pad = round(height*.35)
    patch = cv2.copyMakeBorder(ink,pad,pad,pad,pad,cv2.BORDER_CONSTANT,value=255)
    return [x+left,y+top,width,height], cv2.cvtColor(patch,cv2.COLOR_GRAY2BGR)


def strong(reading):
    return reading['mean'] >= .98 and reading['lowest'] >= .90


def inspect(frames, operation, ocr):
    """Only images, mock tap/room observations and eligible references enter this function."""
    trace = []
    def result(reason, code=None):
        return dict(decision='reject' if code is None else 'candidate',
                    reason=reason, reference=code, trace=trace)

    if len(frames)!=4 or any(not isinstance(f,np.ndarray) or f.dtype != np.uint8 or
                            f.shape not in ((686,720,3),(1058,720,3),(1988,720,3)) or
                            f.shape != frames[0].shape for f in frames):
        return result('missing_frame')
    before, first, after, last = frames
    if not operation['roomBefore'] or operation['roomBefore'] != operation['roomAfter']:
        return result('room_changed')
    if not np.array_equal(before,first) or not np.array_equal(after,last):
        return result('unstable')
    if np.array_equal(before,after):
        return result('unchanged')
    before_boxes, after_boxes = rows(before,0), rows(after,1)
    sent, pending = operation['sent'], operation['pending']
    if len(set(sent)) != len(sent) or len(set(pending)) != len(pending):
        return result('collision')
    if not set(pending).issubset(sent):
        return result('invalid_scope')
    if not (len(sent) == len(before_boxes) == len(after_boxes) in (3,5,10)):
        return result('incomplete_scope')
    for side, boxes in enumerate((before_boxes,after_boxes)):
        for x,y,w,h in boxes:
            if (not (440 <= w <= 540 and 112 <= h <= 150) or (x>120) != bool(side)
                or min(x,y,before.shape[1]-x-w,before.shape[0]-y-h)<10):
                return result('direction_or_bounds')
    tx, ty = operation['tap']
    taps = [i for i,(x,y,w,h) in enumerate(before_boxes) if x<tx<x+w and y<ty<y+h//2]
    rings = components(cv2.inRange(after,(15,155,235),(50,190,255)))
    if len(taps)!=1 or len(rings)!=1:
        return result('ambiguous_target')
    rx,ry,rw,rh = rings[0]
    hits = [i for i,(x,y,w,h) in enumerate(after_boxes)
            if all(3<=d<=10 for d in (x-rx,y-ry,rx+rw-x-w,ry+rh-y-h))]
    if len(hits)!=1:
        return result('no_landing')
    targets = [taps[0],hits[0]]
    selected = []
    labels = {}  # Only within this observation, for byte-identical heading labels.
    reason = None
    for side,(frame,boxes) in enumerate(((before,before_boxes),(after,after_boxes))):
        refs = []
        for i,box in enumerate(boxes):
            x,y,w,h = box
            target = i == targets[side]
            record = dict(side=side,box=box,target=target)
            trace.append(record)
            segment = line(frame,(x+6,y+4,w-12,h//2-4))
            if segment is None:
                return result('unreadable_header')
            decoded = decode(crop(frame,(x+6,y+4,w-12,h//2-4)),side)
            if decoded is None:
                record.update(ink=segment[0], error='unsupported_or_malformed')
                reason = reason or 'bad_glyphs'
                refs.append(None)
                continue
            ref, size, weight, label = decoded
            cache_key = (label.shape,label.tobytes())
            if cache_key not in labels:
                labels[cache_key] = ocr.read(label)
            header = labels[cache_key]
            record.update(label=header,ink=segment[0],reference=ref,size=size,weight=weight)
            refs.append(ref)
            if header['text'] != LABEL or ref not in sent:
                reason = reason or 'header_mismatch'
            elif not strong(header):
                reason = reason or 'low_confidence'
            if target:
                selected.append(ref)
                if not side:
                    ix,iy,iw,ih = segment[0]
                    if not (ix <= tx < ix+iw and iy <= ty < iy+ih):
                        return result('tap_outside_label')
                    segment = line(frame,(x+6,y+h//2,w-12,h//2-4))
                    if segment is None:
                        return result('unreadable_reply')
                    coords,patch = segment
                    reply = ocr.read(patch)
                    record.update(reply=reply,replyInk=coords)
                    if (not strong(reply) or reply['text'] not in SUCCESS
                        or not exact_reply(crop(frame,(x+6,y+h//2,w-12,h//2-4)),size,weight,reply['text'])):
                        reason = reason or 'not_confirmed'
        if len(set(refs)) != len(refs):
            reason = reason or 'duplicate'
    if reason:
        return result(reason)
    if selected[0] != selected[1]:
        return result('wrong_landing')
    if selected[0] not in pending:
        return result('not_pending')
    return result('visual_only',selected[0])
