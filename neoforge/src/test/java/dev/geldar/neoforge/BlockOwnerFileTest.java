package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BlockOwnerFileTest {
    private static final String WORLD = "world";

    @TempDir
    Path dir;

    private final List<String> infos = new ArrayList<>();
    private final List<String> warnings = new ArrayList<>();
    private final OperatorSink sink = new OperatorSink() {
        @Override
        public void info(String message) {
            infos.add(message);
        }

        @Override
        public void warn(String message) {
            warnings.add(message);
        }
    };

    private Path file() {
        return dir.resolve("blockowner.log");
    }

    /** Complete lines only: a flush that is still writing its first line reads as zero. */
    private int linesOnDisk() throws IOException {
        return Files.exists(file()) ? (int) Files.readString(file()).lines().filter(l -> l.endsWith("}")).count() : 0;
    }

    @Test
    void aRestartReplaysTheEntries() throws IOException {
        try (BlockOwnerFile out = new BlockOwnerFile(file(), sink)) {
            out.append(WORLD, 1, 64, 2, "alpha", "stone");
        }
        BlockOwnerStore store = new BlockOwnerStore();
        new BlockOwnerFile(file(), sink).replay(store);
        BlockOwnerStore.Snapshot s = store.snapshot(WORLD, 0, 0);
        assertEquals(1, s.entries().size());
        assertEquals("alpha", s.entries().get(0).owner());
        assertEquals("stone", s.entries().get(0).block());
    }

    @Test
    void laterLinesWinAndAClearLineRemoves() throws IOException {
        try (BlockOwnerFile out = new BlockOwnerFile(file(), sink)) {
            out.append(WORLD, 1, 64, 2, "alpha", "stone");
            out.append(WORLD, 1, 64, 2, "beta", "dirt");
            out.append(WORLD, 5, 64, 5, "gamma", null);
            out.append(WORLD, 5, 64, 5, null, null);
        }
        BlockOwnerStore store = new BlockOwnerStore();
        try (BlockOwnerFile in = new BlockOwnerFile(file(), sink)) {
            in.replay(store);
        }
        List<BlockOwnerStore.Entry> entries = store.snapshot(WORLD, 0, 0).entries();
        assertEquals(1, entries.size());
        assertEquals("beta", entries.get(0).owner());
        assertEquals("dirt", entries.get(0).block());
    }

    @Test
    void aTornLastLineIsSkippedWithoutAWarning() throws IOException {
        String good = "{\"w\":\"world\",\"x\":1,\"y\":64,\"z\":2,\"o\":\"alpha\",\"b\":null}\n";
        Files.writeString(file(), good + "{\"w\":\"world\",\"x\":3", StandardCharsets.UTF_8);
        BlockOwnerStore store = new BlockOwnerStore();
        try (BlockOwnerFile in = new BlockOwnerFile(file(), sink)) {
            in.replay(store);
        }
        assertEquals(1, store.entryCount());
        assertTrue(warnings.isEmpty());
        assertTrue(Files.exists(file()));
    }

    @Test
    void aCorruptFileStartsEmptyWithOneWarning() throws IOException {
        String good = "{\"w\":\"world\",\"x\":1,\"y\":64,\"z\":2,\"o\":\"alpha\",\"b\":null}\n";
        Files.writeString(file(), good + "not json at all\n" + good, StandardCharsets.UTF_8);
        BlockOwnerStore store = new BlockOwnerStore();
        try (BlockOwnerFile in = new BlockOwnerFile(file(), sink)) {
            in.replay(store);
        }
        assertEquals(0, store.entryCount());
        assertEquals(1, warnings.size());
        assertFalse(warnings.get(0).contains("alpha"));
        assertFalse(warnings.get(0).contains("world"));
        assertTrue(Files.exists(dir.resolve("blockowner.log.corrupt")));
        assertFalse(Files.exists(file()));
    }

    @Test
    void compactionKeepsTheLiveEntriesOnly() throws IOException {
        BlockOwnerStore store = new BlockOwnerStore();
        try (BlockOwnerFile out = new BlockOwnerFile(file(), sink)) {
            out.replay(store);
            for (int i = 0; i < 10; i++) {
                store.place(WORLD, i, 64, 0, "alpha", null);
                out.append(WORLD, i, 64, 0, "alpha", null);
            }
            for (int i = 0; i < 100; i++) {
                store.place(WORLD, 0, 64, 1, "gen" + i, null);
                out.append(WORLD, 0, 64, 1, "gen" + i, null);
            }
        }
        assertEquals(11, store.entryCount());
        List<String> lines = Files.readAllLines(file());
        assertEquals(11, lines.size());
        assertFalse(Files.exists(dir.resolve("blockowner.log.part")));
        BlockOwnerStore restarted = new BlockOwnerStore();
        try (BlockOwnerFile in = new BlockOwnerFile(file(), sink)) {
            in.replay(restarted);
        }
        assertEquals(11, restarted.entryCount());
        assertEquals("gen99", restarted.snapshot(WORLD, 0, 0).entries().stream()
                .filter(e -> e.z() == 1).findFirst().orElseThrow().owner());
    }

    @Test
    void closeFlushesTheQueue() throws IOException {
        BlockOwnerFile out = new BlockOwnerFile(file(), sink);
        out.append(WORLD, 1, 64, 2, "alpha", "stone");
        out.append(WORLD, 3, 64, 4, "beta", null);
        out.append(WORLD, 5, 64, 6, "gamma", null);
        out.close();
        assertEquals(3, Files.readAllLines(file()).size());
    }

    @Test
    void theWriterFlushesWithoutClose() throws Exception {
        try (BlockOwnerFile out = new BlockOwnerFile(file(), sink, 20L)) {
            out.replay(new BlockOwnerStore());
            out.append(WORLD, 1, 64, 2, "alpha", null);
            long deadline = System.nanoTime() + 5_000_000_000L;
            while (linesOnDisk() == 0 && System.nanoTime() < deadline) {
                Thread.sleep(10);
            }
            assertEquals(1, linesOnDisk());
        }
    }
}
