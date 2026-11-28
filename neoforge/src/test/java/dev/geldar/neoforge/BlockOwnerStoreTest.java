package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class BlockOwnerStoreTest {
    private static final String WORLD = "world";

    @Test
    void lastWriterWins() {
        BlockOwnerStore store = new BlockOwnerStore();
        store.place(WORLD, 1, 64, 2, "alpha", "stone");
        store.place(WORLD, 1, 64, 2, "beta", "dirt");
        BlockOwnerStore.Snapshot s = store.snapshot(WORLD, 0, 0);
        assertEquals(1, s.entries().size());
        assertEquals("beta", s.entries().get(0).owner());
        assertEquals("dirt", s.entries().get(0).block());
        assertFalse(s.truncated());
    }

    @Test
    void clearRemovesTheEntry() {
        BlockOwnerStore store = new BlockOwnerStore();
        store.place(WORLD, 1, 64, 2, "alpha", "stone");
        store.clear(WORLD, 1, 64, 2);
        BlockOwnerStore.Snapshot s = store.snapshot(WORLD, 0, 0);
        assertTrue(s.entries().isEmpty());
        assertFalse(s.truncated());
        assertEquals(0, store.entryCount());
    }

    @Test
    void placeWithNoOwnerClearsThePosition() {
        BlockOwnerStore store = new BlockOwnerStore();
        store.place(WORLD, 1, 64, 2, "alpha", "stone");
        store.place(WORLD, 1, 64, 2, null, "stone");
        assertTrue(store.snapshot(WORLD, 0, 0).entries().isEmpty());
        store.place(WORLD, 1, 64, 2, "a".repeat(65), "stone");
        assertTrue(store.snapshot(WORLD, 0, 0).entries().isEmpty());
    }

    @Test
    void moreThan4096EntriesAnswerExactly4096InOrderAndTruncate() {
        BlockOwnerStore store = new BlockOwnerStore();
        for (int y = 4096; y >= 0; y--) {
            store.place(WORLD, 0, y, 0, "alpha", null);
        }
        BlockOwnerStore.Snapshot s = store.snapshot(WORLD, 0, 0);
        assertEquals(BlockOwnerStore.SNAPSHOT_LIMIT, s.entries().size());
        assertTrue(s.truncated());
        assertEquals(0, s.entries().get(0).y());
        assertEquals(4095, s.entries().get(4095).y());
    }

    @Test
    void exactly4096EntriesAreNotTruncated() {
        BlockOwnerStore store = new BlockOwnerStore();
        for (int y = 0; y < 4096; y++) {
            store.place(WORLD, 0, y, 0, "alpha", null);
        }
        BlockOwnerStore.Snapshot s = store.snapshot(WORLD, 0, 0);
        assertEquals(4096, s.entries().size());
        assertFalse(s.truncated());
    }

    @Test
    void evictedChunkAnswersEmptyAndTruncated() {
        BlockOwnerStore store = new BlockOwnerStore(2, 1_000, 16);
        store.place(WORLD, 0, 64, 0, "alpha", null);
        store.place(WORLD, 16, 64, 0, "beta", null);
        store.place(WORLD, 32, 64, 0, "gamma", null);
        BlockOwnerStore.Snapshot evicted = store.snapshot(WORLD, 0, 0);
        assertTrue(evicted.entries().isEmpty());
        assertTrue(evicted.truncated());
        assertEquals(1, store.snapshot(WORLD, 1, 0).entries().size());
        assertTrue(store.hasEvicted());
    }

    @Test
    void entryCapEvictsTheOldestChunkFirst() {
        BlockOwnerStore store = new BlockOwnerStore(10, 3, 16);
        store.place(WORLD, 0, 64, 0, "alpha", null);
        store.place(WORLD, 0, 65, 0, "alpha", null);
        store.place(WORLD, 16, 64, 0, "beta", null);
        store.place(WORLD, 16, 65, 0, "beta", null);
        assertEquals(2, store.entryCount());
        assertTrue(store.snapshot(WORLD, 0, 0).truncated());
        assertFalse(store.snapshot(WORLD, 1, 0).truncated());
        assertEquals(2, store.snapshot(WORLD, 1, 0).entries().size());
    }

    @Test
    void forgottenEvictionMakesUnseenChunksTruncated() {
        BlockOwnerStore store = new BlockOwnerStore(1, 1_000, 1);
        store.place(WORLD, 0, 64, 0, "alpha", null);
        store.place(WORLD, 16, 64, 0, "beta", null);
        store.place(WORLD, 32, 64, 0, "gamma", null);
        assertTrue(store.snapshot(WORLD, 9, 9).truncated());
    }

    @Test
    void unseenChunkIsEmptyAndComplete() {
        BlockOwnerStore.Snapshot s = new BlockOwnerStore().snapshot(WORLD, 5, 5);
        assertTrue(s.entries().isEmpty());
        assertFalse(s.truncated());
    }

    @Test
    void negativeCoordinatesMapToTheirOwnChunk() {
        BlockOwnerStore store = new BlockOwnerStore();
        store.place(WORLD, -1, 64, -17, "alpha", null);
        assertEquals(1, store.snapshot(WORLD, -1, -2).entries().size());
        assertTrue(store.snapshot(WORLD, 0, 0).entries().isEmpty());
        assertTrue(store.snapshot(WORLD, -1, -1).entries().isEmpty());
    }

    @Test
    void invalidBlockIsDroppedAndTheOwnerKept() {
        BlockOwnerStore store = new BlockOwnerStore();
        store.place(WORLD, 1, 64, 2, "alpha", "minecraft:stone");
        store.place(WORLD, 2, 64, 2, "alpha", "Stone");
        store.place(WORLD, 3, 64, 2, "alpha", "a".repeat(65));
        for (BlockOwnerStore.Entry e : store.snapshot(WORLD, 0, 0).entries()) {
            assertEquals("alpha", e.owner());
            assertNull(e.block());
        }
        assertEquals(3, store.snapshot(WORLD, 0, 0).entries().size());
    }

    @Test
    void aSnapshotIsConsistentWhileAnotherThreadWrites() throws InterruptedException {
        BlockOwnerStore store = new BlockOwnerStore();
        Thread writer = new Thread(() -> {
            for (int round = 0; round < 300; round++) {
                for (int y = 0; y < 50; y++) {
                    store.place(WORLD, 0, y, 0, "gen" + round, null);
                }
            }
        });
        writer.start();
        List<String> problems = new ArrayList<>();
        while (writer.isAlive()) {
            List<BlockOwnerStore.Entry> entries = store.snapshot(WORLD, 0, 0).entries();
            for (int i = 1; i < entries.size(); i++) {
                if (entries.get(i - 1).y() >= entries.get(i).y()) {
                    problems.add("unordered");
                }
            }
            if (entries.size() > 50) {
                problems.add("too many");
            }
        }
        writer.join();
        assertTrue(problems.isEmpty(), problems.toString());
        assertEquals(50, store.snapshot(WORLD, 0, 0).entries().size());
    }
}
