package dev.geldar.neoforge;

import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The block-owner store's append-only JSON-lines file: one line per change, later lines win. {@link #append} only
 * queues; a background writer thread flushes every few seconds and {@link #close} flushes the rest. The file is
 * compacted (a {@code .part} file, then an atomic rename) once it holds more than twice the live entries.
 *
 * <p>Logs counts and the file's own name only: never a player name, a position or a line's text.
 */
public final class BlockOwnerFile implements AutoCloseable {
    /** How often the writer flushes. */
    static final long FLUSH_MILLIS = 3_000L;
    /** A file this short is never compacted, however few entries are live. */
    static final long COMPACT_MIN_LINES = 64L;

    private final Path path;
    private final OperatorSink sink;
    private final long flushMillis;
    private final CountDownLatch stop = new CountDownLatch(1);
    private final AtomicBoolean closed = new AtomicBoolean();
    /** Guarded by itself; a failed write puts its batch back at the front. */
    private final List<String> pending = new ArrayList<>();
    private BlockOwnerStore store;
    private Thread writer;
    private long fileLines;
    private boolean writeFailing;

    public BlockOwnerFile(Path path, OperatorSink sink) {
        this(path, sink, FLUSH_MILLIS);
    }

    BlockOwnerFile(Path path, OperatorSink sink, long flushMillis) {
        this.path = path;
        this.sink = sink;
        this.flushMillis = flushMillis;
    }

    /** Queues one change for the file. A null or invalid owner is written as a clear, as the store treats it. */
    public void append(String world, int x, int y, int z, String owner, String block) {
        if (closed.get()) {
            return;
        }
        String normalizedOwner = BlockOwnerStore.normalizeOwner(owner);
        String normalizedBlock = normalizedOwner == null ? null : BlockOwnerStore.normalizeBlock(block);
        String line = BlockOwnerLine.encode(
                new BlockOwnerStore.Entry(world, x, y, z, normalizedOwner, normalizedBlock));
        synchronized (pending) {
            pending.add(line);
        }
    }

    /**
     * Loads the file into {@code target} (later lines win; a torn last line is skipped), then starts the writer. A
     * corrupt line before the end moves the file aside as {@code <name>.corrupt}, logs one warning, and leaves the
     * store empty. Call once, before the first {@link #append} is flushed.
     */
    public void replay(BlockOwnerStore target) throws IOException {
        if (store != null) {
            throw new IllegalStateException("replay runs once");
        }
        store = target;
        if (Files.exists(path)) {
            boolean clean;
            try (BufferedReader reader = Files.newBufferedReader(path, StandardCharsets.UTF_8)) {
                clean = loadLines(reader, target);
            }
            if (!clean) {
                target.reset();
                fileLines = 0;
                Files.move(path, path.resolveSibling(path.getFileName() + ".corrupt"),
                        StandardCopyOption.REPLACE_EXISTING);
                sink.warn("Block-owner file is corrupt; moved aside and starting empty");
            }
        }
        sink.info("Block-owner file replayed: " + target.entryCount() + " entries");
        writer = new Thread(this::runWriter, "geldar-block-owner-writer");
        writer.setDaemon(true);
        writer.start();
    }

    /** Stops the writer, then writes whatever is still queued. */
    @Override
    public void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        stop.countDown();
        if (writer != null) {
            try {
                writer.join();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        }
        flush();
    }

    /** Loads every line; false when a line before the last is malformed. Blank lines are skipped. */
    private boolean loadLines(BufferedReader reader, BlockOwnerStore target) throws IOException {
        String held = null;
        long loaded = 0;
        for (String line = reader.readLine(); line != null; line = reader.readLine()) {
            if (held != null) {
                if (!applyLine(held, target)) {
                    return false;
                }
                loaded++;
            }
            held = line;
        }
        if (held != null && applyLine(held, target)) {
            loaded++;
        }
        fileLines = loaded;
        return true;
    }

    private static boolean applyLine(String line, BlockOwnerStore target) {
        if (line.isBlank()) {
            return true;
        }
        BlockOwnerStore.Entry entry = BlockOwnerLine.decode(line);
        if (entry == null) {
            return false;
        }
        if (entry.owner() == null) {
            target.clear(entry.world(), entry.x(), entry.y(), entry.z());
        } else {
            target.place(entry.world(), entry.x(), entry.y(), entry.z(), entry.owner(), entry.block());
        }
        return true;
    }

    private void runWriter() {
        try {
            while (!stop.await(flushMillis, TimeUnit.MILLISECONDS)) {
                flush();
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /** Writes the queued lines, then compacts if the file is over twice the live entries. One caller at a time. */
    private void flush() {
        List<String> batch;
        synchronized (pending) {
            batch = new ArrayList<>(pending);
            pending.clear();
        }
        if (!batch.isEmpty()) {
            try {
                Files.writeString(path, String.join("\n", batch) + "\n", StandardCharsets.UTF_8,
                        StandardOpenOption.CREATE, StandardOpenOption.APPEND);
                fileLines += batch.size();
                writeFailing = false;
            } catch (IOException failed) {
                synchronized (pending) {
                    pending.addAll(0, batch);
                }
                if (!writeFailing) {
                    writeFailing = true;
                    sink.warn("Block-owner file write failed; will retry");
                }
                return;
            }
        }
        if (store != null && needsCompaction()) {
            compact();
        }
    }

    /**
     * Compaction is skipped after any eviction: the live entries leave the evicted chunks out, so a restart would
     * read them as empty and complete. The file keeps its history instead.
     */
    private boolean needsCompaction() {
        return !store.hasEvicted()
                && fileLines > COMPACT_MIN_LINES
                && fileLines > 2L * Math.max(1, store.entryCount());
    }

    private void compact() {
        List<BlockOwnerStore.Entry> live = store.liveEntries();
        StringBuilder body = new StringBuilder();
        for (BlockOwnerStore.Entry entry : live) {
            body.append(BlockOwnerLine.encode(entry)).append('\n');
        }
        Path part = path.resolveSibling(path.getFileName() + ".part");
        try {
            Files.writeString(part, body, StandardCharsets.UTF_8);
            Files.move(part, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            fileLines = live.size();
        } catch (IOException failed) {
            sink.warn("Block-owner file compaction failed; the file keeps its lines");
        }
    }
}
