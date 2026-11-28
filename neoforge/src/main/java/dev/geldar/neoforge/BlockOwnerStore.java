package dev.geldar.neoforge;

import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * Who placed the block at each position, kept in memory and bounded. Pure Java: no NeoForge type is named here.
 *
 * <p>Writes come from the server thread and reads from the NATS dispatcher, so every method is {@code synchronized}
 * on the one store lock: a {@link Snapshot} is taken under that lock and is always one consistent view of a chunk.
 *
 * <p>Bounds (the constants, with the defaults of the public constructor): {@link #MAX_CHUNKS} resident chunks and
 * {@link #MAX_ENTRIES} entries in total. Past either, the chunk written least recently first created is evicted. An
 * evicted chunk is remembered (up to {@link #MAX_REMEMBERED_EVICTIONS} keys) and answers an empty, truncated
 * snapshot, never a silent empty list. Once even that memory is full, the oldest remembered key is forgotten and
 * every chunk that is not resident answers truncated from then on: the fallback is always the conservative answer.
 *
 * <p>An owner is a plain string of 1 to 64 characters. A null or invalid owner on {@link #place} means "no owner",
 * so it clears the position. A block must match {@code ^[a-z0-9_]{1,64}$}; an invalid block is dropped and the owner
 * is kept.
 */
public final class BlockOwnerStore {
    /** Resident chunks kept at most; past this the oldest chunk is evicted. */
    public static final int MAX_CHUNKS = 4096;
    /** Entries kept across all chunks; past this the oldest chunks are evicted. */
    public static final int MAX_ENTRIES = 1_000_000;
    /** Entries a snapshot answers at most; a chunk with more is truncated. */
    public static final int SNAPSHOT_LIMIT = 4096;
    /** Evicted chunk keys remembered before the oldest is forgotten. */
    public static final int MAX_REMEMBERED_EVICTIONS = 65_536;

    private static final int MAX_OWNER_LENGTH = 64;
    private static final Pattern BLOCK = Pattern.compile("^[a-z0-9_]{1,64}$");
    private static final Comparator<Pos> POSITION_ORDER =
            Comparator.comparingInt(Pos::x).thenComparingInt(Pos::y).thenComparingInt(Pos::z);

    /** One recorded position: the world, the block coordinates, the owner and the block (null when dropped). */
    public record Entry(String world, int x, int y, int z, String owner, String block) {}

    /** A chunk's answer: its entries in (x, y, z) order, at most {@link #SNAPSHOT_LIMIT}, and whether it is cut short. */
    public record Snapshot(List<Entry> entries, boolean truncated) {}

    private record ChunkKey(String world, int chunkX, int chunkZ) {}

    private record Pos(int x, int y, int z) {}

    private record Cell(String owner, String block) {}

    private static final class Chunk {
        private final boolean complete;
        private final Map<Pos, Cell> cells = new HashMap<>();

        private Chunk(boolean complete) {
            this.complete = complete;
        }
    }

    private final int maxChunks;
    private final int maxEntries;
    private final int maxRemembered;
    private final LinkedHashMap<ChunkKey, Chunk> chunks = new LinkedHashMap<>();
    private final LinkedHashSet<ChunkKey> evicted = new LinkedHashSet<>();
    private boolean forgotten;
    private boolean everEvicted;
    private int entries;

    public BlockOwnerStore() {
        this(MAX_CHUNKS, MAX_ENTRIES, MAX_REMEMBERED_EVICTIONS);
    }

    BlockOwnerStore(int maxChunks, int maxEntries, int maxRemembered) {
        this.maxChunks = maxChunks;
        this.maxEntries = maxEntries;
        this.maxRemembered = maxRemembered;
    }

    /** The owner if it is 1 to 64 characters, else null. */
    public static String normalizeOwner(String owner) {
        return owner != null && !owner.isEmpty() && owner.length() <= MAX_OWNER_LENGTH ? owner : null;
    }

    /** The block if it matches the registry-path pattern, else null. */
    public static String normalizeBlock(String block) {
        return block != null && BLOCK.matcher(block).matches() ? block : null;
    }

    /** Records who placed the block at a position; the last writer wins. A null or invalid owner clears the position. */
    public synchronized void place(String world, int x, int y, int z, String owner, String block) {
        String normalizedOwner = normalizeOwner(owner);
        if (normalizedOwner == null) {
            clear(world, x, y, z);
            return;
        }
        ChunkKey key = keyOf(world, x, z);
        Chunk chunk = chunks.get(key);
        if (chunk == null) {
            chunk = new Chunk(!isForgotten(key));
            chunks.put(key, chunk);
        }
        if (chunk.cells.put(new Pos(x, y, z), new Cell(normalizedOwner, normalizeBlock(block))) == null) {
            entries++;
        }
        makeRoom(key);
    }

    /** Removes the position's entry, as a break or a replacement does. */
    public synchronized void clear(String world, int x, int y, int z) {
        ChunkKey key = keyOf(world, x, z);
        Chunk chunk = chunks.get(key);
        if (chunk == null) {
            return;
        }
        if (chunk.cells.remove(new Pos(x, y, z)) != null) {
            entries--;
        }
        if (chunk.cells.isEmpty() && chunk.complete) {
            chunks.remove(key);
        }
    }

    /**
     * The chunk's answer. A chunk never seen is empty and complete, unless an eviction forgot it. An evicted or
     * incomplete chunk is empty and truncated.
     */
    public synchronized Snapshot snapshot(String world, int chunkX, int chunkZ) {
        ChunkKey key = new ChunkKey(Objects.requireNonNull(world), chunkX, chunkZ);
        Chunk chunk = chunks.get(key);
        if (chunk == null) {
            return new Snapshot(List.of(), isForgotten(key));
        }
        if (!chunk.complete) {
            return new Snapshot(List.of(), true);
        }
        List<Entry> answer = chunk.cells.entrySet().stream()
                .sorted(Map.Entry.comparingByKey(POSITION_ORDER))
                .limit(SNAPSHOT_LIMIT)
                .map(e -> new Entry(
                        key.world(), e.getKey().x(), e.getKey().y(), e.getKey().z(),
                        e.getValue().owner(), e.getValue().block()))
                .toList();
        return new Snapshot(answer, chunk.cells.size() > SNAPSHOT_LIMIT);
    }

    /** Every resident entry, for compaction. A copy, taken under the lock. */
    public synchronized List<Entry> liveEntries() {
        return chunks.entrySet().stream()
                .flatMap(c -> c.getValue().cells.entrySet().stream()
                        .map(e -> new Entry(
                                c.getKey().world(), e.getKey().x(), e.getKey().y(), e.getKey().z(),
                                e.getValue().owner(), e.getValue().block())))
                .toList();
    }

    /** Clears everything, as a corrupt file does before the store starts empty. */
    public synchronized void reset() {
        chunks.clear();
        evicted.clear();
        forgotten = false;
        everEvicted = false;
        entries = 0;
    }

    /** Entries held now. */
    public synchronized int entryCount() {
        return entries;
    }

    /** Chunks resident now. */
    public synchronized int chunkCount() {
        return chunks.size();
    }

    /** True once any chunk has been evicted since the last {@link #reset()}. */
    public synchronized boolean hasEvicted() {
        return everEvicted;
    }

    private static ChunkKey keyOf(String world, int x, int z) {
        return new ChunkKey(Objects.requireNonNull(world), Math.floorDiv(x, 16), Math.floorDiv(z, 16));
    }

    private boolean isForgotten(ChunkKey key) {
        return forgotten || evicted.contains(key);
    }

    /** Evicts the oldest chunks, never {@code keep}, until both bounds hold. */
    private void makeRoom(ChunkKey keep) {
        while (chunks.size() > maxChunks || entries > maxEntries) {
            ChunkKey oldest = null;
            for (ChunkKey candidate : chunks.keySet()) {
                if (!candidate.equals(keep)) {
                    oldest = candidate;
                    break;
                }
            }
            if (oldest == null) {
                return;
            }
            Chunk gone = chunks.remove(oldest);
            entries -= gone.cells.size();
            remember(oldest);
            everEvicted = true;
        }
    }

    private void remember(ChunkKey key) {
        evicted.add(key);
        if (evicted.size() > maxRemembered) {
            Iterator<ChunkKey> oldest = evicted.iterator();
            oldest.next();
            oldest.remove();
            forgotten = true;
        }
    }
}
