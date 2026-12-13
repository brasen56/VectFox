/**
 * ============================================================================
 * EVENT POINT HASH
 * ============================================================================
 * The ID an event's point is stored under. The store writes it (eventbase-store.js), and a search that needs one
 * stored event reads it by this ID (event-copies.js).
 *
 * Pure: no host imports.
 * ============================================================================
 */

/**
 * The point ID an event is stored under, from its event_id: two-seed djb2 packed into
 * a 53-bit-safe integer. An event read again and an event edited in the Chunk Visualizer keep it, so either replaces
 * the stored event in place. Qdrant accepts uint64 point IDs, but JS only
 * round-trips uint53 without loss, so the value stays at or below
 * MAX_SAFE_INTEGER (2^53 - 1) and survives JSON.stringify / parseInt on every
 * hop.
 *
 * Qdrant treats a same-ID upsert as an overwrite, so a collision silently
 * destroys one event. At 53 bits the expected first collision comes near 134M
 * points (2^27), against ~93k for a 32-bit hash. Two checks surface any loss:
 * the per-batch uniqueness assertion in insertEvents() and the end-of-run count
 * check in runEventBaseIngestion (eventbase-workflow.js).
 *
 * @param {string} id
 * @returns {number}
 */
export function eventPointHash(id) {
    let h1 = 5381;
    let h2 = 0xABCDEF;
    for (let i = 0; i < id.length; i++) {
        const c = id.charCodeAt(i);
        h1 = ((h1 << 5) + h1) ^ c;
        h2 = ((h2 << 5) + h2) ^ c ^ (c << 16);
        h1 >>>= 0;
        h2 >>>= 0;
    }
    // Pack: high 21 bits of h2 + low 32 bits of h1 = 53 bits total.
    // (2^21 - 1) << 32 + (2^32 - 1) = 2^53 - 1 = Number.MAX_SAFE_INTEGER.
    return (h2 >>> 11) * 4294967296 + h1;
}
