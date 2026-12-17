import assert from 'node:assert/strict';
import {
    RateMeter,
    SessionStats,
    formatFps,
    formatBitrate,
    formatByteRate,
    formatBytes,
    utf8ByteLength,
    formatNet,
    byteRateTier,
    bitrateTier,
} from './rdp-stats.js';

// Controllable fake clock.
let T = 0;
const now = () => T;

// --- FPS: 60 frames over 1 second ---
{
    T = 0;
    const s = new SessionStats({ now });
    for (let i = 0; i < 60; i++) {
        T = (1000 / 60) * i;
        s.recordFrame();
    }
    T = 1000;
    const snap = s.snapshot();
    assert.ok(snap.fps >= 58 && snap.fps <= 62, `fps out of range: ${snap.fps}`);
    assert.equal(snap.totalFrames, 60);
}

// --- Stable video stream: 125000 bytes/100ms for 10s => 10 Mbps ---
{
    T = 0;
    const s = new SessionStats({ now });
    for (let t = 0; t <= 10000; t += 100) {
        T = t;
        s.recordVideoBytes(125000);
    }
    T = 10000;
    const snap = s.snapshot();
    const expected = 1e7;
    assert.ok(
        snap.videoBitrateBps >= expected * 0.9 && snap.videoBitrateBps <= expected * 1.1,
        `videoBitrateBps out of range: ${snap.videoBitrateBps}`,
    );
}

// --- Rates go to zero after the window, totals preserved ---
{
    T = 0;
    const s = new SessionStats({ now });
    for (let t = 0; t < 1000; t += 100) {
        T = t;
        s.recordFrame();
        s.recordVideoBytes(1000);
        s.recordRx(500);
        s.recordTx(200);
    }
    const before = s.snapshot();
    assert.ok(before.fps > 0);
    assert.ok(before.videoBitrateBps > 0);
    assert.ok(before.rxBps > 0);
    assert.ok(before.txBps > 0);

    T = 1000 + 2000 + 1; // beyond windowMs
    const after = s.snapshot();
    assert.equal(after.fps, 0);
    assert.equal(after.videoBitrateBps, 0);
    assert.equal(after.rxBps, 0);
    assert.equal(after.txBps, 0);
    assert.equal(after.totalFrames, before.totalFrames);
    assert.equal(after.totalVideoBytes, before.totalVideoBytes);
    assert.equal(after.totalRxBytes, before.totalRxBytes);
    assert.equal(after.totalTxBytes, before.totalTxBytes);
}

// --- reset() clears totals and sinceMs ---
{
    T = 5000;
    const s = new SessionStats({ now });
    T = 5100;
    s.recordFrame();
    s.recordVideoBytes(12345);
    s.recordRx(999);
    s.recordTx(111);
    assert.ok(s.snapshot().totalFrames > 0);

    T = 9000;
    s.reset();
    const snap = s.snapshot();
    assert.equal(snap.totalFrames, 0);
    assert.equal(snap.totalVideoBytes, 0);
    assert.equal(snap.totalRxBytes, 0);
    assert.equal(snap.totalTxBytes, 0);
    assert.equal(snap.sinceMs, 0);
    assert.equal(snap.fps, 0);
    assert.equal(snap.videoBitrateBps, 0);
}

// --- add(0), add(-5), add(NaN) ignored ---
{
    T = 0;
    const m = new RateMeter({ now });
    m.add(0);
    m.add(-5);
    m.add(NaN);
    assert.equal(m.total, 0);
    assert.equal(m.rate(), 0);
    assert.equal(m._buckets.length, 0);
}

// --- Formatting ---
assert.equal(formatFps(59.6), '60');
assert.equal(formatFps(null), '--');
assert.equal(formatBitrate(999), '999 bps');
assert.equal(formatBitrate(1500), '2 Kbps');
assert.equal(formatBitrate(8.24e6), '8 Mbps');
assert.equal(formatBitrate(2.5e9), '3 Gbps');
assert.equal(formatBitrate(-1), '--');
assert.equal(formatByteRate(512), '512 B/s');
assert.equal(formatByteRate(1536), '1.5 KB/s');
assert.equal(formatByteRate(3 * 1048576), '3.0 MB/s');
assert.equal(formatBytes(1536), '1.5 KB');
assert.equal(formatBytes(512), '512 B');
assert.equal(formatBytes(2 * 1073741824), '2.0 GB');

// --- Bucket count is bounded over 60s of 1ms adds ---
{
    T = 0;
    const windowMs = 2000;
    const bucketMs = 100;
    const m = new RateMeter({ windowMs, bucketMs, now });
    for (let t = 0; t < 60000; t += 1) {
        T = t;
        m.add(1);
    }
    assert.ok(
        m._buckets.length <= windowMs / bucketMs + 2,
        `bucket count unbounded: ${m._buckets.length}`,
    );
}

// --- UTF-8 byte length counts bytes, not UTF-16 code units ---
assert.equal(utf8ByteLength(''), 0);
assert.equal(utf8ByteLength('abc'), 3);
assert.equal(utf8ByteLength('中文'), 6);
assert.equal(utf8ByteLength('😀'), 4);

// --- formatNet: per-direction adaptive units for the HUD network metric ---
assert.equal(formatNet(0, 0), '↓0 B/s ↑0 B/s');
assert.equal(formatNet(512, 1536), '↓512 B/s ↑1.5 KB/s');
assert.equal(formatNet(2048, 3 * 1048576), '↓2.0 KB/s ↑3.0 MB/s');
assert.equal(formatNet(null, -1), '--');
assert.equal(byteRateTier(512), 0);
assert.equal(byteRateTier(1536), 1);
assert.equal(byteRateTier(3 * 1048576), 2);
assert.equal(byteRateTier(-1), -1);
assert.equal(bitrateTier(999), 0);
assert.equal(bitrateTier(1500), 1);
assert.equal(bitrateTier(8.24e6), 2);
assert.equal(bitrateTier(2.5e9), 3);

console.log('rdp-stats: OK');
