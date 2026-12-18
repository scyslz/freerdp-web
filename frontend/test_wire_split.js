/**
 * Node test for splitWireMessages(). Builds one message of every wire magic
 * using the exact byte layouts from backend/wire_format.py, concatenates them,
 * and asserts splitWireMessages() restores every message byte-for-byte.
 */
import { splitWireMessages } from './wire-format.js';

function u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; }
function u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; }
function cat(...parts) {
    const len = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}
function magic(s) { return new Uint8Array([...s].map(c => c.charCodeAt(0))); }

// Builders mirroring backend/wire_format.py (little-endian)
const builders = {
    SURF: () => cat(magic('SURF'), u16(1), u16(1920), u16(1080), u16(0x20)),
    DELS: () => cat(magic('DELS'), u16(1)),
    MAPS: () => cat(magic('MAPS'), u16(1), u16(0), u16(0)),
    STFR: () => cat(magic('STFR'), u32(7)),
    ENFR: () => cat(magic('ENFR'), u32(7)),
    S2SF: () => cat(magic('S2SF'), u32(7), u16(1), u16(2), u16(0), u16(0), u16(4), u16(4), u16(3), u16(4)),
    C2SF: () => cat(magic('C2SF'), u32(7), u16(1), u16(2), u16(3), u16(4)),
    S2CH: () => cat(magic('S2CH'), u32(7), u16(1), u16(2), u16(0), u16(0), u16(4), u16(4)),
    EVCT: () => cat(magic('EVCT'), u32(7), u16(2)),
    RSGR: () => cat(magic('RSGR'), u16(1920), u16(1080)),
    CAPS: () => cat(magic('CAPS'), u32(1), u32(2)),
    INIT: () => cat(magic('INIT'), u32(32), u32(1), u32(0)),
    PROG: () => { const d = new Uint8Array(16).fill(0x50); return cat(magic('PROG'), u32(7), u16(1), u16(0), u16(0), u16(4), u16(4), u32(d.length), d); },
    WEBP: () => { const d = new Uint8Array(13).fill(0x57); return cat(magic('WEBP'), u32(7), u16(1), u16(0), u16(0), u16(4), u16(4), u32(d.length), d); },
    TILE: () => { const d = new Uint8Array(16).fill(0x54); return cat(magic('TILE'), u32(7), u16(1), u16(0), u16(0), u16(2), u16(2), u32(d.length), d); },
    CLRC: () => { const d = new Uint8Array(9).fill(0x43); return cat(magic('CLRC'), u32(7), u16(1), u16(0), u16(0), u16(4), u16(4), u32(d.length), d); },
    H264: () => { const n = new Uint8Array(20).fill(0x48), c = new Uint8Array(5).fill(0x63); return cat(magic('H264'), u32(7), u16(1), u16(2), new Uint8Array([0]), u16(0), u16(0), u16(4), u16(4), u32(n.length), u32(c.length), n, c); },
    PPOS: () => cat(magic('PPOS'), u16(10), u16(20)),
    PSYS: () => cat(magic('PSYS'), new Uint8Array([1])),
    PSET: () => { const d = new Uint8Array(16).fill(0x44); return cat(magic('PSET'), u16(2), u16(2), u16(1), u16(1), u32(d.length), d); },
    OPUS: () => { const d = new Uint8Array(120).fill(0x4f); return cat(magic('OPUS'), u32(48000), u16(2), u16(d.length), d); },
    AUDI: () => { const d = new Uint8Array(60).fill(0x41); return cat(magic('AUDI'), u32(48000), u16(2), u16(d.length), d); },
};

// SFIL proper layout: <4s I H h h H H I>
builders.SFIL = () => {
    const b = new Uint8Array(22);
    const dv = new DataView(b.buffer);
    b.set(magic('SFIL'), 0);
    dv.setUint32(4, 7, true);
    dv.setUint16(8, 1, true);
    dv.setInt16(10, 0, true);
    dv.setInt16(12, 0, true);
    dv.setUint16(14, 10, true);
    dv.setUint16(16, 10, true);
    dv.setUint32(18, 0x11223344, true);
    return b;
};

const magics = Object.keys(builders);
const messages = magics.map(k => builders[k]());

export function getTestMessages() {
    return Object.fromEntries(magics.map((k, i) => [k, Buffer.from(messages[i]).toString('hex')]));
}
const blob = cat(...messages);

const parts = splitWireMessages(blob);
if (parts.length !== messages.length) {
    console.error(`expected ${messages.length} parts, got ${parts.length}`);
    process.exit(1);
}
for (let i = 0; i < messages.length; i++) {
    if (parts[i].length !== messages[i].length || !parts[i].every((v, j) => v === messages[i][j])) {
        console.error(`mismatch at ${magics[i]}: expected ${messages[i].length} bytes, got ${parts[i].length}`);
        process.exit(1);
    }
}

// Backward compatibility: a single message yields exactly one identical part.
const single = splitWireMessages(messages[4]); // ENFR
if (single.length !== 1 || single[0].length !== messages[4].length) {
    console.error('single-message compatibility failed');
    process.exit(1);
}

// Unknown magic falls back to one whole frame.
const unknown = cat(magic('XXXX'), new Uint8Array([1, 2, 3]));
const unknownParts = splitWireMessages(unknown);
if (unknownParts.length !== 1 || unknownParts[0].length !== unknown.length) {
    console.error('unknown-magic fallback failed');
    process.exit(1);
}

console.log(`wire splitter test: ${magics.length} magics + compatibility + fallback passed`);
