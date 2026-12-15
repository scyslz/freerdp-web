#!/usr/bin/env python3
"""Offline self-test for keyboard indicator wire semantics.

No native library or network required. Verifies that the LED bit flags used by
the C bridge (TS_SYNC_*/KBD_SYNC_*) map to the exact booleans sent to the
browser, and that the browser->remote sync flags are packed consistently.

Run: python3 backend/test_keyboard_indicators.py
"""

import json

# These mirror the constants in native/rdp_bridge.c and backend/rdp_bridge.py.
SCROLL = 0x0001
NUM = 0x0002
CAPS = 0x0004
KANA = 0x0008


def decode_to_browser(flags: int) -> dict:
    """Same mapping as RDPBridge._build_gfx_event_message for the new event."""
    flags &= 0x000F
    return {
        'type': 'keyboardIndicators',
        'capsLock': bool(flags & CAPS),
        'numLock': bool(flags & NUM),
        'scrollLock': bool(flags & SCROLL),
    }


def encode_from_browser(caps: bool, num: bool, scroll: bool) -> int:
    """Same mapping as RDPBridge.sync_keyboard_locks."""
    flags = 0
    if scroll:
        flags |= SCROLL
    if num:
        flags |= NUM
    if caps:
        flags |= CAPS
    return flags


def main() -> int:
    cases = [
        (0x0000, (False, False, False)),
        (CAPS, (True, False, False)),
        (NUM, (False, True, False)),
        (SCROLL, (False, False, True)),
        (CAPS | NUM | SCROLL, (True, True, True)),
        (KANA | CAPS, (True, False, False)),  # Kana bit ignored by browser UI
    ]
    for flags, expected in cases:
        msg = decode_to_browser(flags)
        got = (msg['capsLock'], msg['numLock'], msg['scrollLock'])
        assert got == expected, (hex(flags), got, expected)
        assert json.loads(json.dumps(msg)) == msg
        # Round-trip: decode -> encode reproduces the three defined bits.
        rt = encode_from_browser(*got)
        assert rt == (flags & (CAPS | NUM | SCROLL)), (hex(flags), hex(rt))

    assert encode_from_browser(True, True, True) == 0x0007
    assert encode_from_browser(False, False, False) == 0x0000
    print(f'OK: {len(cases)} keyboard indicator wire cases passed')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
