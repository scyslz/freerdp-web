#!/usr/bin/env python3
"""Offline self-test for ordered clipboard sync (browser -> remote paste).

No native library, network, or running websockets server required.
Verifies:
  - RDPBridge.send_clipboard_text() runs rdp_clipboard_set_text on the
    rdp_poll thread (via the real _native_poll_and_drain) and only returns
    after the native call completed (bounded timeout otherwise).
  - Failure (rc != 0), empty and oversized text are reported as False.
  - The JSON contract used by server.py's 'clipboard' handler: a request
    carrying an 'id' gets exactly one clipboardAck {id, ok}; bool ids are
    rejected; a request without an id gets an 'error' only on failure.

Run: python3 backend/test_clipboard_sync.py
"""

import asyncio
import json
import queue
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from rdp_bridge import RDPBridge  # noqa: E402


class FakeLib:
    def __init__(self, delay=0.0, rc=0):
        self.delay = delay
        self.rc = rc
        self.calls = []

    def rdp_clipboard_set_text(self, session, data, length):
        if self.delay:
            import time
            time.sleep(self.delay)
        self.calls.append(bytes(data)[:length].decode('utf-8'))
        return self.rc


def make_bridge(fake_lib):
    bridge = object.__new__(RDPBridge)
    bridge._session = 0x1234
    bridge._lib = fake_lib
    bridge._cmd_queue = queue.Queue(maxsize=64)
    bridge.running = True
    return bridge


def run_poll_thread(bridge, stop):
    """Drive the real drain path (rdp_poll is stubbed to return 0)."""
    bridge._lib.rdp_poll = lambda session, timeout_ms: 0
    while not stop.is_set():
        bridge._native_poll_and_drain(10)


def clipboard_reply(data, ok):
    """Mirror server.py's clipboard message handling (JSON reply or None)."""
    req_id = data.get('id')
    has_req_id = (
        (isinstance(req_id, int) and not isinstance(req_id, bool))
        or isinstance(req_id, str)
    )
    if has_req_id:
        return {'type': 'clipboardAck', 'id': req_id, 'ok': bool(ok)}
    if not ok:
        return {'type': 'error', 'message': 'Failed to send clipboard text'}
    return None


async def run_cases():
    lib = FakeLib(delay=0.05)
    bridge = make_bridge(lib)
    stop = threading.Event()
    worker = threading.Thread(target=run_poll_thread, args=(bridge, stop), daemon=True)
    worker.start()
    try:
        # 1) Resolves True only after the poll thread ran the native call.
        ok = await bridge.send_clipboard_text('hello-clipboard')
        assert ok is True, ok
        assert lib.calls == ['hello-clipboard'], lib.calls
        ok = await bridge.send_clipboard_text('中文 ✓')
        assert ok is True and lib.calls[-1] == '中文 ✓', lib.calls

        # 2) Native failure (rc != 0) surfaces as False.
        lib.rc = -1
        assert await bridge.send_clipboard_text('x') is False
        lib.rc = 0

        # 3) Empty / oversized input rejected before enqueue.
        before = len(lib.calls)
        assert await bridge.send_clipboard_text('') is False
        assert await bridge.send_clipboard_text('a' * (1024 * 1024 + 1)) is False
        assert len(lib.calls) == before

        # 4) Missing poll thread -> bounded timeout, never hangs; late
        #    completion of the queued command still succeeds.
        stalled = make_bridge(FakeLib())
        assert await stalled.send_clipboard_text('timeout', timeout=0.1) is False
        _, _, complete = stalled._cmd_queue.get_nowait()
        complete(True)

        # 5) Queued callback reports False when the native call fails.
        failing = make_bridge(FakeLib(rc=-1))
        assert await failing.send_clipboard_text('fail', timeout=0.05) is False
    finally:
        stop.set()
        worker.join(timeout=1)

    # 6) Inactive session returns False without raising.
    inactive = make_bridge(FakeLib())
    inactive._session = None
    assert await inactive.send_clipboard_text('x') is False

    # 7) Wire contract with server.py for clipboardAck / fallback error.
    assert clipboard_reply({'type': 'clipboard', 'text': 't', 'id': 7}, True) == {
        'type': 'clipboardAck', 'id': 7, 'ok': True
    }
    assert clipboard_reply({'type': 'clipboard', 'text': 't', 'id': 'r1'}, False) == {
        'type': 'clipboardAck', 'id': 'r1', 'ok': False
    }
    assert clipboard_reply({'type': 'clipboard', 'text': 't'}, False) == {
        'type': 'error', 'message': 'Failed to send clipboard text'
    }
    assert clipboard_reply({'type': 'clipboard', 'text': 't'}, True) is None
    # bool is an int subclass in Python but is not a valid request id.
    assert clipboard_reply({'type': 'clipboard', 'text': 't', 'id': True}, True) is None
    assert json.loads(json.dumps({'type': 'clipboardAck', 'id': 1, 'ok': False}))['ok'] is False

    print('OK: clipboard sync ordered-ack self-test passed')


if __name__ == '__main__':
    asyncio.run(run_cases())
