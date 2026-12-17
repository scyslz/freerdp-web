/**
 * RDP Session Statistics Module
 *
 * Pure JS (no DOM) sliding-window rate meter for real-time FPS, video bitrate,
 * and network byte rates. Runs in both browsers and Node.js v24+.
 *
 * Units / conventions:
 *   - time values (t, now(), windowMs, bucketMs, sinceMs): milliseconds
 *   - byte counts (video bytes, rx/tx bytes): bytes
 *   - rates from RateMeter.rate(): bytes (or events) per second
 *   - fps: frames per second
 *   - videoBitrateBps: bits per second (bytes/s * 8)
 *   - rxBps / txBps: bytes per second
 */

/**
 * Sliding-window rate meter using fixed-width time buckets.
 * Buckets are pruned from the head so memory stays bounded by windowMs/bucketMs.
 */
export class RateMeter {
    /**
     * @param {Object} [options]
     * @param {number} [options.windowMs=2000] Sliding window width in ms.
     * @param {number} [options.bucketMs=100] Bucket width in ms.
     * @param {() => number} [options.now] Clock function returning ms.
     */
    constructor({ windowMs = 2000, bucketMs = 100, now = () => globalThis.performance.now() } = {}) {
        this._windowMs = windowMs;
        this._bucketMs = bucketMs;
        this._now = now;
        /** @type {{t0: number, sum: number}[]} */
        this._buckets = [];
        this._total = 0;
        this.startedAt = now();
    }

    /**
     * Add an amount to the current bucket.
     * Non-finite or non-positive amounts are ignored.
     *
     * @param {number} [amount=1]
     * @param {number} [t=this._now()]
     */
    add(amount = 1, t = this._now()) {
        if (!Number.isFinite(amount) || amount <= 0) return;
        const t0 = Math.floor(t / this._bucketMs) * this._bucketMs;
        const last = this._buckets[this._buckets.length - 1];
        if (last && last.t0 === t0) {
            last.sum += amount;
        } else {
            this._buckets.push({ t0, sum: amount });
        }
        this._total += amount;
        this._prune(t);
    }

    /**
     * Remove buckets entirely older than the sliding window.
     * A bucket is dropped when b.t0 + bucketMs <= t - windowMs.
     *
     * @param {number} t Current time in ms.
     */
    _prune(t) {
        const cutoff = t - this._windowMs;
        const buckets = this._buckets;
        let head = 0;
        while (head < buckets.length && buckets[head].t0 + this._bucketMs <= cutoff) {
            head++;
        }
        if (head > 0) this._buckets = buckets.slice(head);
    }

    /**
     * Instantaneous rate over the sliding window, in units per second.
     *
     * @param {number} [t=this._now()]
     * @returns {number}
     */
    rate(t = this._now()) {
        this._prune(t);
        if (this._buckets.length === 0) return 0;
        const cutoff = t - this._windowMs;
        let sum = 0;
        for (const b of this._buckets) {
            if (b.t0 + this._bucketMs > cutoff) sum += b.sum;
        }
        const elapsed = Math.max(t - this.startedAt, this._bucketMs);
        const span = Math.min(this._windowMs, elapsed);
        return sum / (span / 1000);
    }

    /**
     * Clear all buckets and reset the cumulative total and start time.
     *
     * @param {number} [t=this._now()]
     */
    reset(t = this._now()) {
        this._buckets = [];
        this._total = 0;
        this.startedAt = t;
    }

    /** @returns {number} Cumulative amount since construction/reset. */
    get total() {
        return this._total;
    }
}

/**
 * Aggregates frame, video-byte, and network-byte rate meters for one session.
 */
export class SessionStats {
    /**
     * @param {Object} [options]
     * @param {number} [options.windowMs=2000] Sliding window width in ms.
     * @param {() => number} [options.now] Clock function returning ms.
     */
    constructor({ windowMs = 2000, now = () => globalThis.performance.now() } = {}) {
        this._now = now;
        this.startedAt = now();
        this.frames = new RateMeter({ windowMs, now });
        this.video = new RateMeter({ windowMs, now });
        this.rx = new RateMeter({ windowMs, now });
        this.tx = new RateMeter({ windowMs, now });
    }

    /** @param {number} [t] */
    recordFrame(t) {
        this.frames.add(1, t === undefined ? this._now() : t);
    }

    /**
     * @param {number} n Byte count entering the graphics pipeline.
     * @param {number} [t]
     */
    recordVideoBytes(n, t) {
        this.video.add(n, t === undefined ? this._now() : t);
    }

    /**
     * @param {number} n Bytes received.
     * @param {number} [t]
     */
    recordRx(n, t) {
        this.rx.add(n, t === undefined ? this._now() : t);
    }

    /**
     * @param {number} n Bytes transmitted.
     * @param {number} [t]
     */
    recordTx(n, t) {
        this.tx.add(n, t === undefined ? this._now() : t);
    }

    /**
     * @param {number} [t=this._now()]
     * @returns {{fps: number, videoBitrateBps: number, rxBps: number, txBps: number,
     *            totalFrames: number, totalVideoBytes: number, totalRxBytes: number,
     *            totalTxBytes: number, sinceMs: number}}
     */
    snapshot(t = this._now()) {
        return {
            fps: this.frames.rate(t),
            videoBitrateBps: this.video.rate(t) * 8,
            rxBps: this.rx.rate(t),
            txBps: this.tx.rate(t),
            totalFrames: this.frames.total,
            totalVideoBytes: this.video.total,
            totalRxBytes: this.rx.total,
            totalTxBytes: this.tx.total,
            sinceMs: t - this.startedAt,
        };
    }

    /** @param {number} [t] */
    reset(t) {
        const at = t === undefined ? this._now() : t;
        this.startedAt = at;
        this.frames.reset(at);
        this.video.reset(at);
        this.rx.reset(at);
        this.tx.reset(at);
    }
}

/**
 * Format a value, returning '--' for null/undefined/NaN/negative inputs.
 *
 * @param {number|null|undefined} v
 * @returns {string}
 */
function _valid(v) {
    return v !== null && v !== undefined && Number.isFinite(v) && v >= 0;
}

/** @param {number|null|undefined} fps Frames per second. */
export function formatFps(fps) {
    if (!_valid(fps)) return '--';
    return String(Math.round(fps));
}

/** @param {number|null|undefined} bps Bits per second (decimal 1000 units). */
export function formatBitrate(bps) {
    if (!_valid(bps)) return '--';
    if (bps < 1000) return `${Math.round(bps)} bps`;
    if (bps < 1e6) return `${Math.round(bps / 1e3)} Kbps`;
    if (bps < 1e9) return `${Math.round(bps / 1e6)} Mbps`;
    return `${Math.round(bps / 1e9)} Gbps`;
}

/** @param {number|null|undefined} Bps Bytes per second (binary 1024 units). */
export function formatByteRate(Bps) {
    if (!_valid(Bps)) return '--';
    if (Bps < 1024) return `${Math.round(Bps)} B/s`;
    if (Bps < 1024 * 1024) return `${(Bps / 1024).toFixed(1)} KB/s`;
    if (Bps < 1024 * 1024 * 1024) return `${(Bps / 1048576).toFixed(1)} MB/s`;
    return `${(Bps / 1073741824).toFixed(1)} GB/s`;
}

/**
 * Unit tier (0..3) for a byte/s rate, or -1 for an invalid value.
 * Used by the HUD to pick a box width that matches the current unit.
 * @param {number|null|undefined} Bps
 * @returns {number}
 */
export function byteRateTier(Bps) {
    if (!_valid(Bps)) return -1;
    if (Bps < 1024) return 0;
    if (Bps < 1024 * 1024) return 1;
    if (Bps < 1024 * 1024 * 1024) return 2;
    return 3;
}

/**
 * Unit tier (0..3) for a bit/s rate: bps, Kbps, Mbps, Gbps (-1 if invalid).
 * @param {number|null|undefined} bps
 * @returns {number}
 */
export function bitrateTier(bps) {
    if (!_valid(bps)) return -1;
    if (bps < 1000) return 0;
    if (bps < 1e6) return 1;
    if (bps < 1e9) return 2;
    return 3;
}

/**
 * Compact HUD network string with per-direction adaptive units.
 * @param {number|null|undefined} rxBps Bytes/s received
 * @param {number|null|undefined} txBps Bytes/s sent
 * @returns {string}
 */
export function formatNet(rxBps, txBps) {
    if (!_valid(rxBps) && !_valid(txBps)) return '--';
    return `↓${formatByteRate(rxBps)} ↑${formatByteRate(txBps)}`;
}

/**
 * UTF-8 byte length of a JS string (TextEncoder when available, manual fallback).
 * @param {string} s
 * @returns {number}
 */
export function utf8ByteLength(s) {
    if (typeof s !== 'string' || !s.length) return 0;
    if (typeof TextEncoder !== 'undefined') {
        if (!utf8ByteLength._enc) utf8ByteLength._enc = new TextEncoder();
        return utf8ByteLength._enc.encode(s).length;
    }
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) bytes += 1;
        else if (c < 0x800) bytes += 2;
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length
            && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
            bytes += 4;
            i++;
        } else bytes += 3;
    }
    return bytes;
}

/** @param {number|null|undefined} n Cumulative byte count (binary 1024 units). */
export function formatBytes(n) {
    if (!_valid(n)) return '--';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(1)} GB`;
}
