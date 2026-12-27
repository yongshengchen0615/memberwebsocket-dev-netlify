"""#952 TEST worker. No direct messaging, device lifecycle or booking writes."""
import asyncio
import base64
import os
import re
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, UTC
from types import MappingProxyType
from typing import Protocol

import httpx
import numpy as np
from mobilerun_core import AndroidStateProvider
from mobilerun_core.devices.state.native import ObservationSource
from mobilerun_sdk import Mobilerun

from line_vision import Reader

LINE = 'jp.naver.line.android'
IDS = ('operationId tenantId destinationId jobId deviceId roomId nativeId '
       'receiptId accountId taskId routeEpoch').split()
OPAQUE = re.compile(r'[a-zA-Z0-9_-]{1,128}')
HEADING = '預約識別碼：'
TIMEOUT = 3.0


@dataclass(frozen=True, repr=False)
class Origin:
    scope: dict
    title: str


@dataclass(frozen=True, repr=False)
class Frame:
    scope: dict
    side: str
    observation_id: str
    reply_id: str
    frame_id: str
    captured: datetime
    rgb: np.ndarray
    header_height: int


@dataclass(frozen=True, repr=False)
class Target:
    path: tuple
    bounds: tuple
    point: tuple | None
    viewport: tuple
    reply: str | None


class TrustedSource(Protocol):
    """Private dependencies supplied only by the protected worker, never a JSON caller.

    Requires independent native identifiers, direction, same-frame attestation and
    pre-export masking of both UI and pixels. Stock SDK cannot supply these.
    """
    def available(self, device_id: str) -> bool: ...
    def lookup(self, task_id: str) -> dict | None: ...
    def begin(self, permit) -> bool: ...
    def origin(self, permit) -> Origin | None: ...
    def masked_access(self, permit) -> bool: ...
    def current(self, permit) -> bool: ...
    def position(self, permit) -> bool: ...
    def capture(self, permit, side, observation, target: Target) -> Frame | None: ...
    def reserve(self, permit, first: Frame, observation, target: Target) -> bool: ...
    def verify_pair(self, permit, first: Frame, tap: datetime, second: Frame) -> bool: ...


class _Blocked(Exception):
    pass


def _check(ok, reason):
    if not ok:
        raise _Blocked(reason)


def _forbidden(*args):
    raise _Blocked('unsupported_read')


class _Device:
    """Use the SDK directly for cloud transport, with core's Android native parser."""
    def __init__(self, sdk, device_id):
        self.id = device_id
        self.sdk = sdk
        self.provider = AndroidStateProvider(ObservationSource(
            device_id, lambda: 'android', lambda: {'get_ui_tree'}, lambda: 'android',
            self._tree, _forbidden, _forbidden, _forbidden))

    def idle(self):
        response = self.sdk.devices.with_raw_response.retrieve(self.id)
        data = response.json()
        _check(response.status_code == 200 and data.get('id') == self.id and
               data.get('platform') == 'android' and data.get('state') == 'ready' and
               'activeTaskId' in data and data['activeTaskId'] in (None, ''), 'not_idle')

    async def _tree(self, *, filter):
        response = self.sdk.devices.state.with_raw_response.ui(self.id, filter=filter)
        _check(response.status_code == 200, 'ui_unavailable')
        return response.json()

    def observe(self):
        return asyncio.run(self.provider.get_state(screenshot=False))

    def tap(self, point):
        response = self.sdk.devices.actions.with_raw_response.tap(self.id, x=point[0], y=point[1])
        _check(response.status_code == 204, 'tap_uncertain')


@contextmanager
def cloud_device(api_key, device_id):
    """One configured device per lease. No auto-discovery, boot, redirects or retries."""
    if not api_key or not OPAQUE.fullmatch(device_id) or os.environ.get('MOBILERUN_CUSTOM_HEADERS'):
        raise ValueError('invalid_configuration')
    with httpx.Client(trust_env=False, follow_redirects=False) as http:
        with Mobilerun(api_key=api_key, base_url='https://api.mobilerun.ai/v1',
                       timeout=TIMEOUT, max_retries=0, http_client=http) as sdk:
            yield _Device(sdk, device_id)


def _role(element, name):
    return element.package_name == LINE and element.resource_id in (name, LINE+':id/'+name)


def _bounds(element, parent):
    box = element.bounds
    _check(element.package_name == LINE and element.visible is True and element.enabled is True
           and not element.editable and not element.password and box
           and all(type(i) is int for i in box)
           and parent[0] <= box[0] < box[2] <= parent[2]
           and parent[1] <= box[1] < box[3] <= parent[3], 'clipped')
    return box


def _one(nodes):
    _check(len(nodes) == 1, 'ambiguous_target')
    return nodes[0]


def _locate(obs, permit, origin, before):
    raw = obs.raw_state
    _check(obs.device_id == permit['deviceId'] and obs.screenshot is None and obs.focused_app == LINE
           and obs.phone_state.keyboard_visible is False and obs.phone_state.editable is False
           and not obs.ime_elements and not any(raw.get(k) for k in ('truncated','hasMore','degraded','error'))
           and obs.elements and len(obs.elements) <= 4000 and obs.geometry.input_size, 'invalid_ui')
    w, h = obs.geometry.input_size
    _check(240 <= w <= 10000 and 320 <= h <= 10000, 'invalid_screen')
    screen = (0, 0, w, h)
    title = _one([e for e in obs.elements if _role(e, 'header_title')])
    area = _one([e for e in obs.elements if _role(e, 'chat_ui_message_list')])
    viewport = _bounds(area, screen)
    _check(title.text == origin.title and _bounds(title, screen)[3] <= viewport[1], 'room_changed')
    code = permit['reference']
    # A second appearance, including a cropped or previously visible original,
    # prevents attributing the transition to a unique incoming quote.
    label = _one([e for e in obs.elements if code in (e.text or '')])
    _check(not any(code in (e.content_description or '') for e in obs.elements), 'ambiguous_target')
    _check(label.text == HEADING+code and not label.child_ids and not label.content_description and
           label.class_name == 'android.widget.TextView', 'inexact_header')
    content = obs.parent_of(label)
    _check(content is not None, 'missing_row')
    row = obs.parent_of(content) if before else content
    _check(row and _role(row, 'chat_ui_row_text_message') and row.parent_id == area.node_id
           and not row.text and not row.content_description,
           'invalid_structure')
    outer = _bounds(row, viewport)
    for element in obs.elements:
        _check(not any(element.raw.get(k) for k in ('truncated','hasMore','error')), 'partial_ui')
        if element.node_id[:len(row.node_id)] == row.node_id or element in (area, title):
            continue
        b = element.bounds
        if b and row.node_id[:len(element.node_id)] != element.node_id:
            _check(not (b[0] < outer[2] and b[2] > outer[0] and b[1] < outer[3] and b[3] > outer[1]),
                   'overlay')
    if before:
        _check(_role(content, 'chat_ui_replied_original') and content.clickable is True
               and not content.text and not content.content_description and
               _role(label, 'chat_ui_content_text') and content.child_ids == (label.node_id,)
               and len(row.child_ids) == 2, 'not_native_quote')
        reply = _one([e for e in obs.children_of(row) if _role(e, 'chat_ui_message_text')])
        quote = _bounds(content, outer)
        _bounds(label, quote)
        body = _bounds(reply, outer)
        _check(quote[3] <= body[1] and not reply.child_ids and not reply.content_description
               and reply.class_name == 'android.widget.TextView'
               and all(b[0] < w*.25 and b[0]+b[2] < w*.96 for b in (quote, body)), 'not_incoming')
        _check(isinstance(reply.text, str) and re.fullmatch(r'[\u3400-\u9fff，。！、？]{1,48}', reply.text),
               'unsafe_or_partial_reply')
        return Target(content.node_id, quote, content.center, viewport, reply.text)
    _check(_role(label, 'chat_ui_message_text') and row.child_ids == (label.node_id,), 'not_original')
    body = _bounds(label, outer)
    _check(body[2] > w*.75 and body[0]+body[2] > w*1.04, 'not_outgoing')
    return Target(label.node_id, body, None, viewport, None)


def _image(frame, permit, observation, side):
    _check(isinstance(frame, Frame) and frame.side == side and frame.scope == permit
           and frame.observation_id == observation.observation_id and OPAQUE.fullmatch(frame.frame_id)
           and OPAQUE.fullmatch(frame.reply_id) and frame.reply_id != permit['nativeId'], 'unbound_image')
    img = frame.rgb
    _check(type(img) is np.ndarray and img.ndim == 3 and img.dtype == np.uint8 and img.shape[2] == 3
           and img.flags.c_contiguous and img.flags.owndata and img.flags.writeable, 'invalid_image')
    h, w = img.shape[:2]
    split = frame.header_height
    _check(type(split) is int and 24 <= split <= 128 and 100 <= w <= 1280 and h*w <= 160000
           and (24 <= h-split <= 128 if side == 'quote' else h == split), 'invalid_size')
    return img


def _encode(img):
    return {'height': img.shape[0], 'width': img.shape[1], 'rgb': base64.b64encode(img).decode('ascii')}


def _utc(t):
    return t.astimezone(UTC).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def run(permit, device, source: TrustedSource | None, reader: Reader):
    """Process exactly one authorized work item. A returned observation grants no write authority."""
    frames = []
    try:
        _check(source is not None, 'origin_unavailable')
        _check(type(permit) is dict and set(permit) == set(IDS+['reference', 'expiresAt'])
               and all(isinstance(permit[k], str) and OPAQUE.fullmatch(permit[k]) for k in IDS)
               and re.fullmatch('[0-9a-f]{10}', permit['reference']) and device.id == permit['deviceId']
               and permit['receiptId'] != permit['nativeId'], 'invalid_permit')
        p = MappingProxyType(permit.copy())
        expiry = datetime.fromisoformat(p['expiresAt'])
        _check(expiry.utcoffset() == UTC.utcoffset(None) and expiry > datetime.now(UTC), 'expired')
        origin = source.origin(p)
        _check(isinstance(origin, Origin) and origin.scope == p and origin.title, 'origin_unavailable')
        _check(source.masked_access(p) is True and callable(getattr(source, 'capture', None)),
               'masked_capture_unavailable')

        def check(min_seconds=0):
            _check(source.current(p) is True and source.masked_access(p) is True
                   and (expiry-datetime.now(UTC)).total_seconds() > min_seconds
                   and origin.scope == p, 'source_changed')

        def read(before):
            check(TIMEOUT)
            device.idle()
            check(TIMEOUT)
            obs = device.observe()
            check()
            return obs, _locate(obs, p, origin, before)

        check(TIMEOUT)
        device.idle()
        check(TIMEOUT)
        # Even the next job for this room starts from a fresh navigation proof.
        # No blind Back, coordinate reuse, or jumping via the message search.
        _check(source.position(p) is True, 'navigation_unavailable')
        obs, target = read(True)
        first = source.capture(p, 'quote', obs, target)
        frames.append(first)
        quoted = _image(first, p, obs, 'quote')
        started = time.monotonic()
        again, verified = read(True)
        _check(again.observation_id != obs.observation_id and verified == target, 'unstable_quote')
        check(2*TIMEOUT)
        _check(first.scope == p and first.captured <= datetime.now(UTC), 'unbound_image')
        _check(source.reserve(p, first, again, verified) is True, 'jump_denied')
        device.idle()
        check(TIMEOUT)
        tap = datetime.now(UTC)
        _check(time.monotonic()-started < 2 and 0 < (tap-first.captured).total_seconds() < 5,
               'stale_quote')
        device.tap(verified.point)
        obs2, original = read(False)
        _check(original.viewport == target.viewport, 'viewport_changed')
        second = source.capture(p, 'original', obs2, original)
        frames.append(second)
        landed = _image(second, p, obs2, 'original')
        final, stable = read(False)
        _check(first.scope == p and second.scope == p and original == stable
               and len({o.observation_id for o in (obs, again, obs2, final)}) == 4
               and first.frame_id != second.frame_id and first.reply_id == second.reply_id
               and first.captured < tap < second.captured <= datetime.now(UTC)
               and (second.captured-first.captured).total_seconds() <= 15
               and _utc(first.captured) < _utc(tap) < _utc(second.captured), 'unverified_transition')
        check()
        quoted.setflags(write=False)
        landed.setflags(write=False)
        _check(source.verify_pair(p, first, tap, second) is True, 'unverified_pair')
        header = HEADING+p['reference']
        _check(reader.read(quoted[:first.header_height]) == header and reader.read(landed) == header
               and reader.read(quoted[first.header_height:]) == target.reply, 'ocr_mismatch')
        check()
        return {**{k: p[k] for k in IDS}, 'status': 'observed', 'reference': p['reference'],
                'replyId': first.reply_id, 'replyText': target.reply,
                'firstAt': _utc(first.captured), 'jumpAt': _utc(tap), 'secondAt': _utc(second.captured),
                'quoteImage': _encode(quoted), 'originalImage': _encode(landed)}
    except _Blocked as exc:
        return {'status': 'blocked', 'reason': str(exc)}
    except Exception:
        return {'status': 'blocked', 'reason': 'observation_unavailable'}
    finally:
        for frame in frames:
            if isinstance(frame, Frame) and type(frame.rgb) is np.ndarray and frame.rgb.flags.owndata:
                frame.rgb.setflags(write=True)
                frame.rgb.fill(0)
