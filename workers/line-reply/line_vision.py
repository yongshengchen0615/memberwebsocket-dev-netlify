"""Official PaddleOCR PP-OCRv5_mobile_rec ONNX for *already isolated* RGB lines, CPU only."""
import hashlib
import json

import cv2
import numpy as np

ONNX = 'PaddlePaddle/PP-OCRv5_mobile_rec_onnx@ed152b8b495f84de93cda5709d768548a9127622'
DICTIONARY = 'PaddlePaddle/PP-OCRv5_mobile_rec@682f20538d8c086cb2128e5cfac775e6c4904e85'
FILES = {
    'config.json': '6df1587ae056f0b987125fc894b17f62ae3a12644fa2488d108f19377da9c1a8',
    'inference.onnx': 'da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092',
}


class Reader:
    """Load the approved local model once. One worker thread per predictor."""
    def __init__(self, directory):
        for name, digest in FILES.items():
            if hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest:
                raise ValueError('model_mismatch')
        cv2.setNumThreads(1)
        self.model = cv2.dnn.readNetFromONNX(str(directory/'inference.onnx'))
        config = json.loads((directory/'config.json').read_text())
        self.symbols = [''] + config['PostProcess']['character_dict'] + [' ']

    def read(self, rgb):
        """Reject cut edges, flat/blurred images and uncertain characters. No text repairs."""
        grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        border = np.concatenate((grey[0], grey[-1], grey[:, 0], grey[:, -1]))
        if int(border.max()) - int(border.min()) > 18:
            return None
        if np.median(border) < 128:
            grey = 255-grey
        if int(grey.max()) - int(grey.min()) < 85:
            return None
        grey = cv2.normalize(grey, None, 0, 255, cv2.NORM_MINMAX)
        x, y, w, h = cv2.boundingRect((grey < 115).astype('uint8'))
        if min(x, y, grey.shape[1]-x-w, grey.shape[0]-y-h) < 4 or not 18 <= h <= 96:
            return None
        ink = grey[y:y+h, x:x+w]
        if cv2.Laplacian(ink, cv2.CV_64F).var() < 300:
            return None
        pad = round(h*.35)
        patch = cv2.copyMakeBorder(ink, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255)
        # RecResizeImg + CTCLabelDecode. Decode the full alphabet first, then
        # compare the result to the native text. No expected ID in decoding.
        width = int(np.ceil(patch.shape[1]*48/patch.shape[0]))
        if not 24 <= width <= 1280:
            return None
        pixels = cv2.resize(patch, (width, 48)).astype(np.float32)
        batch = np.zeros((1, 3, 48, max(320, width)), np.float32)
        try:
            batch[0, :, :, :width] = pixels/127.5-1
            self.model.setInput(batch)
            out = self.model.forward()[0]
        finally:
            batch.fill(0)
            pixels.fill(0)
        if out.shape[1] != len(self.symbols) or not np.isfinite(out).all():
            return None
        ids = out.argmax(axis=1)
        emit = (ids != 0) & np.r_[True, ids[1:] != ids[:-1]]
        confidence = out.max(axis=1)[emit]
        if not confidence.size or confidence.mean() < .98 or confidence.min() < .90 or confidence.max() > 1:
            return None
        return ''.join(self.symbols[i] for i in ids[emit])
