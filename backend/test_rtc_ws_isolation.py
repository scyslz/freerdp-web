#!/usr/bin/env python3
"""Offline regression tests for RTC/WS decoupling fixes.

No aiortc / native library needed: fakes emulate the pieces of aiortc that
WebRTCManager touches. Run: python3 backend/test_rtc_ws_isolation.py
"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))

import webrtc_transport as wt  # noqa: E402


class FakePC:
    def __init__(self, config=None):
        self.connectionState = 'new'
        self.iceGatheringState = 'complete'
        self.localDescription = SimpleNamespace(sdp='ANSWER-SDP')
        self.events = {}
        self.closed = False

    def on(self, name):
        def deco(fn):
            self.events[name] = fn
            return fn
        return deco

    def createDataChannel(self, label, ordered=True):
        def on(name):
            def deco(fn):
                return fn
            return deco
        ch = SimpleNamespace(label=label, readyState='open', on=on,
                             send=lambda *a: None)
        return ch

    async def setRemoteDescription(self, desc):
        self.remote = desc

    async def createAnswer(self):
        return SimpleNamespace(sdp='answer')

    async def setLocalDescription(self, answer):
        self.localDescription = SimpleNamespace(sdp='ANSWER-SDP')

    async def close(self):
        self.closed = True
        self.connectionState = 'closed'

    async def addIceCandidate(self, cand):
        self.last_candidate = cand


class FakeWS:
    def __init__(self):
        self.sent = []

    async def send(self, msg):
        self.sent.append(msg)


def install_fakes():
    wt.AIORTC_AVAILABLE = True
    wt.RTCPeerConnection = FakePC
    wt.RTCSessionDescription = lambda sdp, type: SimpleNamespace(sdp=sdp, type=type)
    wt.RTCConfiguration = lambda servers: SimpleNamespace(servers=servers)
    wt.RTCIceServer = lambda urls, username=None, credential=None: SimpleNamespace(
        urls=urls, username=username, credential=credential)
    wt.get_ice_servers = lambda: []
    wt.candidate_from_sdp = None


async def test_offer_dedup():
    install_fakes()
    mgr = wt.WebRTCManager()
    ws = FakeWS()
    answer1 = await mgr.handle_offer(1, 'SAME-SDP', ws)
    sess = mgr.get_session(1)
    pc1 = sess.pc
    assert answer1 == 'ANSWER-SDP'
    assert pc1.closed is False

    # Identical SDP -> cached answer, same PC, no rebuild.
    answer2 = await mgr.handle_offer(1, 'SAME-SDP', ws, offer_id=2)
    assert answer2 == 'ANSWER-SDP'
    assert mgr.get_session(1).pc is pc1
    assert pc1.closed is False

    # Different SDP -> rebuild is still allowed.
    await mgr.handle_offer(1, 'DIFFERENT-SDP', ws)
    assert mgr.get_session(1).pc is not pc1
    assert pc1.closed is True
    print('test_offer_dedup: PASS')


async def test_mdns_ice_skip():
    install_fakes()
    mgr = wt.WebRTCManager()
    ws = FakeWS()
    await mgr.handle_offer(2, 'SDP', ws)
    sess = mgr.get_session(2)
    pc = sess.pc
    # mDNS candidate -> skipped (addIceCandidate never called with it).
    await mgr.handle_remote_ice(2, {'candidate': 'candidate:1 1 udp 2130706431 abc-def.local 54321 typ host'})
    assert not hasattr(pc, 'last_candidate')
    # Normal host-ip candidate -> passed through.
    await mgr.handle_remote_ice(2, {'candidate': 'candidate:1 1 udp 2130706431 192.168.1.2 54321 typ host'})
    assert pc.last_candidate is not None
    print('test_mdns_ice_skip: PASS')


async def main():
    await test_offer_dedup()
    await test_mdns_ice_skip()


if __name__ == '__main__':
    asyncio.run(main())
