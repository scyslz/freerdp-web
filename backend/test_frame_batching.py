"""Offline tests for frame-aligned batching in RDPBridge._stream_frames.

No native library or WebSocket required: the native lib, sender and wire
builder are all faked, so this test can run anywhere with python3.
"""
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import rdp_bridge as rb
from rdp_bridge import RDPBridge, RDPConfig


class FakeSender:
    def __init__(self):
        self.binary = []
        self.texts = []

    async def send_bytes(self, data):
        self.binary.append(bytes(data))

    async def send_text(self, data):
        self.texts.append(data)

    @property
    def name(self):
        return 'test-ws'


class FakeEvent:
    def __init__(self, type_, frame_id=1, **kw):
        self.type = type_
        self.frame_id = frame_id
        self.__dict__.update(kw)


class FakeLib:
    """Scripted event source. Each poll yields one scripted event batch."""
    def __init__(self, poll_batches):
        self.poll_batches = list(poll_batches)
        self.idx = 0
        self.events = []

    def rdp_poll(self, session, timeout_ms):
        self.events = list(self.poll_batches[self.idx]) if self.idx < len(self.poll_batches) else []
        self.idx += 1
        return 0

    def rdp_gfx_has_events(self, session):
        return 1 if self.events else 0

    def rdp_gfx_get_event(self, session, out):
        ev = self.events.pop(0)
        target = getattr(out, '_obj', out)
        for k, v in ev.__dict__.items():
            setattr(target, k, v)
        return 0

    def rdp_gfx_is_active(self, session):
        return 1

    def rdp_gfx_get_codec(self, session):
        return 0

    def rdp_get_error(self, session):
        return None

    def rdp_get_transcoder_stats(self, *args):
        return 0

    def rdp_get_diagnostics(self, *args):
        return 0


# The drain loop passes ctypes.byref(gfx_event) to rdp_gfx_get_event; our fake
# lib stores the event on the byref wrapper. Patch _stream_frames' event read by
# replacing rdp_gfx_get_event behaviour via a custom byref-compatible shim.
class FakeByRef:
    def __init__(self, holder):
        self._obj = holder


def make_bridge(poll_batches, builder):
    sender = FakeSender()
    bridge = object.__new__(RDPBridge)
    bridge.config = RDPConfig(host='test')
    bridge.sender = sender
    bridge._pending_sender = None
    bridge._lib = FakeLib(poll_batches)
    bridge._session = object()
    bridge.running = True
    bridge._frame_task = None
    bridge._audio_task = None
    bridge._frame_count = 0
    bridge._end_frames = 0
    bridge._cpu_native_s = 0.0
    bridge._cpu_encode_s = 0.0
    bridge._tx_bytes = 0
    bridge._load_stats = {}
    bridge.disconnect_callback = None
    bridge._cmd_queue = __import__('queue').Queue()
    bridge._build_gfx_event_message = builder
    bridge._log_context = lambda: 'test'
    bridge._diagnostics = lambda: ''
    bridge._diagnostics_kv = lambda: {}
    bridge._session_id_safe = lambda: 0
    return bridge, sender


def simple_builder(event):
    """Return a distinct wire-ish bytes payload per event type."""
    kind = {
        rb.RDP_GFX_EVENT_START_FRAME: b'STFR',
        rb.RDP_GFX_EVENT_END_FRAME: b'ENFR',
        rb.RDP_GFX_EVENT_WEBP_TILE: b'WEBP',
        rb.RDP_GFX_EVENT_POINTER_POSITION: b'PPOS',
        rb.RDP_GFX_EVENT_CLIPBOARD_TEXT: b'{"type":"clipboard","text":"hi"}',
        rb.RDP_GFX_EVENT_SOLID_FILL: b'SFIL',
    }.get(event.type, b'MISC')
    if event.type == rb.RDP_GFX_EVENT_CLIPBOARD_TEXT:
        return kind
    return kind + bytes([event.frame_id & 0xFF])


async def run_stream(bridge, max_polls=20):
    task = asyncio.create_task(bridge._stream_frames())
    # Give the stream loop enough poll cycles to consume scripted batches.
    for _ in range(max_polls):
        await asyncio.sleep(0)
        if bridge._lib.idx >= len(bridge._lib.poll_batches) and not bridge.running:
            break
    bridge.running = False
    try:
        await asyncio.wait_for(task, timeout=1)
    except asyncio.TimeoutError:
        task.cancel()
        await task


def test_frame_messages_batched_together():
    events = [
        FakeEvent(rb.RDP_GFX_EVENT_START_FRAME, 1),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 1),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 1),
        FakeEvent(rb.RDP_GFX_EVENT_SOLID_FILL, 1),
        FakeEvent(rb.RDP_GFX_EVENT_END_FRAME, 1),
    ]
    bridge, sender = make_bridge([events], simple_builder)
    # Stop after the single scripted poll.
    async def stop_after_poll():
        while bridge._lib.idx < 1:
            await asyncio.sleep(0)
        bridge.running = False
    asyncio.run(_run_with_stop(bridge, stop_after_poll))

    assert len(sender.binary) == 1, sender.binary
    payload = sender.binary[0]
    assert payload.startswith(b'STFR'), payload
    assert payload.endswith(b'ENFR\x01'), payload
    assert payload.count(b'WEBP') == 2, payload
    assert b'SFIL' in payload
    assert bridge._frame_count == 1


async def _run_with_stop(bridge, stopper):
    stop_task = asyncio.create_task(stopper())
    await run_stream(bridge)
    await stop_task


def test_control_messages_flush_without_end_frame():
    events = [
        FakeEvent(rb.RDP_GFX_EVENT_POINTER_POSITION, 1),
        FakeEvent(rb.RDP_GFX_EVENT_POINTER_POSITION, 1),
    ]
    bridge, sender = make_bridge([events], simple_builder)
    asyncio.run(run_stream(bridge))
    # Pointer-only batch must be flushed within the same poll cycle.
    assert len(sender.binary) == 1, sender.binary
    assert sender.binary[0].count(b'PPOS') == 2
    assert bridge._frame_count == 0


def test_clipboard_text_not_batched():
    events = [
        FakeEvent(rb.RDP_GFX_EVENT_START_FRAME, 3),
        FakeEvent(rb.RDP_GFX_EVENT_CLIPBOARD_TEXT, 3),
        FakeEvent(rb.RDP_GFX_EVENT_END_FRAME, 3),
    ]
    bridge, sender = make_bridge([events], simple_builder)
    asyncio.run(run_stream(bridge))
    assert len(sender.texts) == 1
    assert 'clipboard' in sender.texts[0]
    assert len(sender.binary) == 1
    assert b'clipboard' not in sender.binary[0]
    assert sender.binary[0].startswith(b'STFR')
    assert sender.binary[0].endswith(b'ENFR\x03')


def test_multiple_frames_are_separate_batches():
    frame1 = [
        FakeEvent(rb.RDP_GFX_EVENT_START_FRAME, 1),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 1),
        FakeEvent(rb.RDP_GFX_EVENT_END_FRAME, 1),
    ]
    frame2 = [
        FakeEvent(rb.RDP_GFX_EVENT_START_FRAME, 2),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 2),
        FakeEvent(rb.RDP_GFX_EVENT_END_FRAME, 2),
    ]
    bridge, sender = make_bridge([frame1, frame2], simple_builder)
    asyncio.run(run_stream(bridge))
    assert len(sender.binary) == 2, sender.binary
    assert sender.binary[0].startswith(b'STFR\x01') and sender.binary[0].endswith(b'ENFR\x01')
    assert sender.binary[1].startswith(b'STFR\x02') and sender.binary[1].endswith(b'ENFR\x02')
    assert bridge._frame_count == 2


def test_large_frame_flushes_by_size_threshold():
    """A frame whose tiles exceed BATCH_FLUSH_BYTES flushes before END_FRAME.

    This bounds latency for large/slow frames: they must not wait until the
    END_FRAME arrives to transmit. Splitting across WS writes is safe because
    wire message order is preserved (worker still sees STFR -> tiles -> ENFR).
    """
    events = [
        FakeEvent(rb.RDP_GFX_EVENT_START_FRAME, 9),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 9),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 9),
        FakeEvent(rb.RDP_GFX_EVENT_WEBP_TILE, 9),
        FakeEvent(rb.RDP_GFX_EVENT_END_FRAME, 9),
    ]
    big = b'WEBP' + b'x' * (20 * 1024)  # 3 tiles ~60KB > 48KB threshold
    def big_builder(event):
        if event.type == rb.RDP_GFX_EVENT_WEBP_TILE:
            return big
        return simple_builder(event)
    bridge, sender = make_bridge([events], big_builder)
    asyncio.run(run_stream(bridge))
    # Must have flushed at least twice (mid-frame size threshold + END_FRAME),
    # proving a large frame is not held until END_FRAME.
    assert len(sender.binary) >= 2, len(sender.binary)
    assert bridge._frame_count == 1


if __name__ == '__main__':
    test_frame_messages_batched_together()
    test_control_messages_flush_without_end_frame()
    test_clipboard_text_not_batched()
    test_multiple_frames_are_separate_batches()
    test_large_frame_flushes_by_size_threshold()
    print('backend frame batching tests: 5 passed')
