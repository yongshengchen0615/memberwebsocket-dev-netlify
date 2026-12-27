"""Offline SDK + OCR integration. No real keys, phones, screenshots or notifications."""
import base64
import hashlib
import os
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np
import subprocess

from line_reply import run, Reader, cloud_device, Frame, Origin, LINE


def now():
    return datetime.now(UTC)


def reference_uuid(code):
    return code[:8]+'-'+code[8:]+str(uuid4())[11:]


def scope(code='abc1234567'):
    fields = ('operationId tenantId destinationId jobId deviceId roomId nativeId receiptId '
              'accountId taskId routeEpoch').split()
    return {**{k: str(uuid4()) for k in fields}, 'reference': code, 'replyReference': reference_uuid(code),
            'expiresAt': (now()+timedelta(seconds=17)).isoformat()}


def node(role, bounds, text='', children=(), clickable=False):
    return {'packageName': LINE, 'className': 'android.widget.TextView' if text else 'android.widget.LinearLayout',
            'resourceId': LINE+':id/'+role, 'isEnabled': True, 'isVisibleToUser': True,
            'isClickable': clickable, 'text': text, 'children': list(children),
            'boundsInScreen': dict(zip(('left', 'top', 'right', 'bottom'), bounds))}


def tree(header, text, before):
    label = node('header_title', [20, 10, 620, 80], 'test')
    if before:
        preview = node('chat_ui_content_text', [40, 238, 549, 308], header)
        anchor = node('chat_ui_replied_original', [37, 235, 555, 315], children=[preview], clickable=True)
        reply = node('chat_ui_message_text', [40, 318, 450, 385], text)
        row = node('chat_ui_row_text_message', [25, 222, 570, 397], children=[anchor, reply])
    else:
        original = node('chat_ui_message_text', [194, 605, 689, 700], header)
        row = node('chat_ui_row_text_message', [180, 600, 701, 750], children=[original])
    viewport = node('chat_ui_message_list', [0, 96, 720, 1000], children=[row])
    return {'a11y_tree': node('root', [0, 0, 720, 1080], children=[label, viewport]),
            'device_context': {'screen_bounds': {'width': 720, 'height': 1080}},
            'phone_state': {'packageName': LINE, 'isEditable': False, 'keyboardVisible': False}}


class Synthetic:
    """Represents capabilities the public cloud API does not provide."""
    def __init__(self, permit):
        self.scope = permit.copy()
        self.reply = '已幫你訂好'
        self.header = '預約識別碼：'+permit['reference']
        self.taps = self.reads = self.calls = 0
        self.reply_id = str(uuid4())
        self.edit = lambda raw, count: None
        self.tap_status = 204
        self.frames = []
        self.proofs = {}
        self.valid = self.masked = self.pair = True

    def available(self, device):
        return device == self.scope['deviceId'] and self.valid and self.masked

    def send(self, client, request, *args, **kwargs):
        self.calls += 1
        route = '/v1/devices/'+self.scope['deviceId']
        path = request.url.path
        if request.method == 'GET' and path == route:
            data = dict(id=self.scope['deviceId'], platform='android', state='ready', activeTaskId=None)
        elif request.method == 'GET' and path == route+'/ui-state':
            self.reads += 1
            data = tree(self.header, self.reply, not self.taps)
            self.edit(data, self.reads)
        elif request.method == 'POST' and path == route+'/tap':
            self.taps += 1
            return httpx.Response(self.tap_status, request=request)
        else:
            raise AssertionError('unexpected SDK path')
        return httpx.Response(200, json=data, request=request)

    def origin(self, permit):
        return Origin(self.scope.copy(), 'test') if self.valid else None

    def masked_access(self, permit):
        return self.masked

    def position(self, permit):
        return self.valid

    def current(self, permit):
        return self.valid

    def render(self, side):
        values = [self.header] + ([self.reply] if side == 'quote' else [])
        command = ['magick', '-size', f'570x{len(values)*75}', 'xc:white',
                   '-fill', '#131313', '-font', 'Noto-Sans-CJK-TC', '-pointsize', '36']
        for i, value in enumerate(values):
            command += ['-annotate', f'+10+{48+i*75}', value]
        data = subprocess.check_output(command + ['-depth', '8', 'rgb:-'])
        return np.frombuffer(data, np.uint8).reshape(-1, 570, 3).copy()

    def capture(self, permit, side, observation, target):
        img = self.render(side)
        frame = Frame(self.scope.copy(), side, observation.observation_id, self.reply_id,
                      str(uuid4()), now(), img, 75)
        return self.record(frame)

    def record(self, frame):
        # Synthetic stand-in for a pre-export ledger. Never reconstruct a
        # missing proof from the pixels handed back to verify_pair().
        self.proofs[frame.side+'Proof'] = {
            'operationId': self.scope['operationId'], 'replyReference': self.scope['replyReference'],
            'replyId': self.reply_id, 'role': frame.side, 'frameId': frame.frame_id,
            'sha256': hashlib.sha256(frame.rgb.tobytes()).hexdigest()}
        self.frames.append(frame)
        return frame

    def reserve(self, permit, first, observation, target):
        return True

    def verify_pair(self, permit, first, tap, second):
        return self.proofs if self.pair else None


class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reader = Reader(Path(os.environ['LINE_OCR_MODEL']))

    def setUp(self):
        self.scope = scope()
        self.fake = Synthetic(self.scope)

    def observe(self, source=True):
        with patch.object(httpx.Client, 'send', autospec=True, side_effect=self.fake.send):
            with cloud_device('offline', self.scope['deviceId']) as device:
                return run(self.scope, device, self.fake if source else None, self.reader)

    def test_origin_required_before_sdk(self):
        self.assertEqual(self.observe(False)['reason'], 'origin_unavailable')
        self.fake.masked = False
        self.assertEqual(self.observe()['reason'], 'masked_capture_unavailable')
        self.fake.masked = True
        self.fake.scope['jobId'] = str(uuid4())
        self.assertEqual(self.observe()['status'], 'blocked')
        self.assertEqual(self.fake.calls, 0)

    def test_real_sdk_tap_and_real_ocr(self):
        result = self.observe()
        self.assertEqual(result['status'], 'observed', result.get('reason'))
        self.assertEqual(result['replyText'], self.fake.reply)
        self.assertEqual(result['reference'], self.scope['reference'])
        self.assertEqual(result['replyReference'], self.scope['replyReference'])
        for side, frame in zip(('quote', 'original'), self.fake.frames, strict=True):
            image = base64.b64decode(result[side+'Image']['rgb'], validate=True)
            self.assertEqual(result[side+'Proof'], {
                'role': side, 'operationId': result['operationId'], 'replyReference': result['replyReference'],
                'replyId': result['replyId'], 'frameId': frame.frame_id, 'sha256': hashlib.sha256(image).hexdigest()})
        self.assertEqual(self.fake.taps, 1)
        self.assertEqual(self.fake.reads, 4)
        self.assertTrue(all(not frame.rgb.any() for frame in self.fake.frames))
        self.assertLess(result['firstAt'], result['jumpAt'])
        self.assertLess(result['jumpAt'], result['secondAt'])

    def test_negative_text_is_never_classified_here(self):
        self.fake.reply = '尚未預約成功'
        result = self.observe()
        self.assertEqual(result.get('replyText'), self.fake.reply, result.get('reason'))
        self.assertNotIn('confirmed', result)

    def test_recheck_room_before_tap(self):
        def edit(ui, count):
            if count == 2:
                ui['a11y_tree']['children'][0]['text'] = 'changed'
        self.fake.edit = edit
        self.assertEqual(self.observe()['status'], 'blocked')
        self.assertEqual(self.fake.taps, 0)

    def test_tap_timeout_no_retry(self):
        self.fake.tap_status = 504
        self.assertEqual(self.observe()['status'], 'blocked')
        self.assertEqual(self.fake.taps, 1)

    def test_pair_unverified_no_output(self):
        self.fake.pair = False
        result = self.observe()
        self.assertEqual(result['status'], 'blocked')
        self.assertEqual(set(result), {'status', 'reason'})

    def test_boolean_pair_insufficient(self):
        self.fake.verify_pair = lambda *args: True
        self.assertEqual(self.observe().get('reason'), 'unverified_pair')

    def test_display_code_alone_is_not_a_permit(self):
        self.scope.pop('replyReference', None)
        self.fake = Synthetic(self.scope)
        self.assertEqual(self.observe().get('reason'), 'invalid_permit')
        self.assertEqual(self.fake.calls, 0)

    def test_invalid_or_drifted_event_uuid(self):
        ref = self.scope['replyReference']
        for value in (ref.upper(), ref.replace('-', ''), ref[:14]+'3'+ref[15:], reference_uuid('abc1234568')):
            with self.subTest(value=value):
                self.scope['replyReference'] = value
                self.fake = Synthetic(self.scope)
                self.assertEqual(self.observe().get('reason'), 'invalid_permit')
                self.assertEqual(self.fake.calls, 0)
        self.scope['replyReference'] = ref
        self.fake = Synthetic(self.scope)
        self.fake.scope['replyReference'] = reference_uuid(self.scope['reference'])
        self.assertEqual(self.observe().get('reason'), 'origin_unavailable')
        self.assertEqual(self.fake.calls, 0)

    def test_incorrect_pair_receipts_fail_before_ocr(self):
        for role in ('quote', 'original'):
            other = 'original' if role == 'quote' else 'quote'
            for field in ('operationId', 'replyReference', 'replyId', 'role', 'sha256', 'frameId', 'missing', 'extra'):
                with self.subTest(role=role, field=field):
                    self.fake = Synthetic(self.scope)
                    def wrong_pair(*args):
                        pair = self.fake.proofs
                        if field == 'missing':
                            del pair[role+'Proof']
                        else:
                            pair[role+'Proof'][field] = {
                                'role': other, 'replyReference': reference_uuid(self.scope['reference']),
                                'sha256': pair[other+'Proof']['sha256'],
                                'frameId': pair[other+'Proof']['frameId']}.get(field, str(uuid4()))
                        return pair
                    self.fake.verify_pair = wrong_pair
                    with patch.object(self.reader, 'read') as read:
                        result = self.observe()
                        read.assert_not_called()
                    self.assertEqual(result.get('reason'), 'unverified_pair')
                    self.assertEqual(set(result), {'status', 'reason'})
                    self.assertTrue(all(not f.rgb.any() for f in self.fake.frames))

    def test_identical_rgb_even_with_distinct_frames(self):
        render = self.fake.render
        # Same raw bytes in two otherwise valid, differently shaped images.
        sample = render('quote')
        self.fake.render = lambda role: sample.copy() if role == 'quote' else sample.reshape(75, 1140, 3).copy()
        with patch.object(self.reader, 'read') as read:
            self.assertEqual(self.observe().get('reason'), 'identical_images')
            read.assert_not_called()
        self.assertEqual(len({f.frame_id for f in self.fake.frames}), 2)

    def test_one_changed_pixel_after_capture(self):
        capture = self.fake.capture
        def change(*args):
            frame = capture(*args)
            if frame.side == 'quote':
                frame.rgb[0, 0, 0] ^= 1
            return frame
        self.fake.capture = change
        self.assertEqual(self.observe().get('reason'), 'unverified_pair')

    def test_independent_target_with_same_reply_and_other_messages(self):
        def move(row, dy):
            b = row['boundsInScreen']
            b['top'] += dy
            b['bottom'] += dy
            for child in row['children']:
                move(child, dy)
            return row

        def edit(ui, count):
            before = count <= 2
            rows = ui['a11y_tree']['children'][1]['children']
            for i, other in enumerate(('1234567890', 'abc1234568')):
                nearby = tree('預約識別碼：'+other, self.fake.reply, before)
                adjacent = nearby['a11y_tree']['children'][1]['children'][0]
                rows.insert(0, move(adjacent, (1 if before else -1) * (i+1) * 190))
            if before:
                rows.append(node('chat_ui_row_image', [44, 806, 430, 960]))
        self.fake.edit = edit
        result = self.observe()
        self.assertEqual(result.get('reference'), self.scope['reference'], result.get('reason'))
        self.assertEqual(self.fake.taps, 1)

    def test_missing_or_wrong_origin(self):
        for k in ('accountId', 'roomId', 'nativeId', 'receiptId', 'routeEpoch', 'operationId'):
            with self.subTest(k=k):
                self.fake = Synthetic(self.scope)
                self.fake.scope[k] = str(uuid4())
                self.assertEqual(self.observe()['reason'], 'origin_unavailable')
                self.assertEqual(self.fake.calls, 0)

    def test_ordinary_self_duplicate_clipped_and_wrong_landing(self):
        def mutate(ui, count):
            row = ui['a11y_tree']['children'][1]['children'][0]
            if mode == 'ordinary':
                row['children'][0]['resourceId'] = 'plain'
            if mode == 'duplicate':
                ui['a11y_tree']['children'][1]['children'].append(row.copy())
            if mode == 'clipped':
                row['boundsInScreen']['top'] = 70
            if mode == 'self':
                row['boundsInScreen']['right'] = 695
                for part in row['children']:
                    part['boundsInScreen']['left'] = 250
                    part['boundsInScreen']['right'] = 680
                row['children'][0]['children'][0]['boundsInScreen']['left'] = 262
            if mode == 'wrong' and count >= 3:
                row['children'][0]['text'] = '預約識別碼：abc1234568'
        for mode in ('ordinary','duplicate','clipped','self','wrong'):
            with self.subTest(mode=mode):
                self.fake = Synthetic(self.scope)
                self.fake.edit = mutate
                self.assertEqual(self.observe()['status'], 'blocked')
                self.assertEqual(self.fake.taps, int(mode == 'wrong'))

    def test_invalid_reference(self):
        for code in ('abc123456', 'abc12345678', 'ABC1234567', 'abc12345-67c0-4000-8000-000000000001'):
            self.scope['reference'] = code
            self.fake = Synthetic(self.scope)
            self.assertEqual(self.observe()['status'], 'blocked')
            self.assertEqual(self.fake.calls, 0)

    def test_truncated_ocr_rejected_and_images_erased(self):
        render = self.fake.render
        def cut(side):
            img = render(side)
            if side == 'original':
                img[:, 254:] = 255
            return img
        self.fake.render = cut
        result = self.observe()
        self.assertEqual(result['reason'], 'ocr_mismatch')
        self.assertTrue(all(not frame.rgb.any() for frame in self.fake.frames))

    def test_stale_lease_after_first_image(self):
        capture = self.fake.capture
        def revoke(*args):
            self.fake.valid = False
            return capture(*args)
        self.fake.capture = revoke
        self.assertEqual(self.observe()['status'], 'blocked')
        self.assertEqual(self.fake.taps, 0)

    def test_swapped_pair_and_reply(self):
        for k in ('tenantId', 'jobId', 'replyId', 'frameId'):
            with self.subTest(k=k):
                self.fake = Synthetic(self.scope)
                capture = self.fake.capture
                def edit(*args):
                    from dataclasses import replace
                    frame = capture(*args)
                    if frame.side == 'original':
                        if k == 'frameId':
                            return replace(frame, frame_id=self.fake.frames[0].frame_id)
                        if k == 'replyId':
                            return replace(frame, reply_id=str(uuid4()))
                        frame.scope[k] = str(uuid4())
                    return frame
                self.fake.capture = edit
                self.assertEqual(self.observe()['status'], 'blocked')
                self.assertTrue(all(not f.rgb.any() for f in self.fake.frames))

    def test_scope_expiry_or_unavailable_navigation(self):
        self.scope['expiresAt'] = (now()+timedelta(seconds=1)).isoformat()
        self.fake = Synthetic(self.scope)
        self.assertEqual(self.observe()['status'], 'blocked')
        self.assertEqual(self.fake.calls, 0)
        self.scope = scope()
        self.fake = Synthetic(self.scope)
        self.fake.position = lambda p: False
        self.assertEqual(self.observe()['reason'], 'navigation_unavailable')
        self.assertEqual(self.fake.reads, 0)

    def test_sdk_empty_active_task(self):
        original_send = self.fake.send

        def idle(client, request, *args, **kw):
            response = original_send(client, request, *args, **kw)
            if request.url.path.endswith(self.scope['deviceId']):
                return httpx.Response(200, json={**response.json(), 'activeTaskId': ''}, request=request)
            return response

        self.fake.send = idle
        self.assertEqual(self.observe()['status'], 'observed')

    def test_busy_device_and_unverified_reply_id(self):
        original_send = self.fake.send
        def busy(client, request, *args, **kw):
            response = original_send(client, request, *args, **kw)
            return httpx.Response(200, json={**response.json(), 'activeTaskId': 'someone-else'},
                                  request=request)
        self.fake.send = busy
        self.assertEqual(self.observe()['reason'], 'not_idle')
        self.assertEqual(self.fake.reads, 0)
        self.fake = Synthetic(self.scope)
        self.fake.reply_id = self.scope['nativeId']
        self.assertEqual(self.observe()['reason'], 'unbound_image')
        self.assertEqual(self.fake.taps, 0)

    def test_no_tap_without_unique_locked_reservation(self):
        self.fake.reserve = lambda *args: False
        self.assertEqual(self.observe()['reason'], 'jump_denied')
        self.assertEqual(self.fake.taps, 0)
