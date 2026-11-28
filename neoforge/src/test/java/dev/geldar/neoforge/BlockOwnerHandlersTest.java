package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class BlockOwnerHandlersTest {
    private static final String AGENT = "ag_wren_02";
    private static final String HUMAN_NAME = "Alex";
    private static final String OVERWORLD = "minecraft:overworld";

    @TempDir
    Path dir;

    private final List<String> warnings = new ArrayList<>();
    private final List<BlockOwnerHandlers.Change> changes = new ArrayList<>();
    private final OperatorSink sink = new OperatorSink() {
        @Override
        public void info(String message) {}

        @Override
        public void warn(String message) {
            warnings.add(message);
        }
    };
    private BlockOwnerStore store;
    private BlockOwnerFile file;
    private BlockOwnerHandlers handlers;

    @BeforeEach
    void setUp() {
        store = new BlockOwnerStore();
        file = new BlockOwnerFile(dir.resolve("blockowner.log"), sink);
        handlers = new BlockOwnerHandlers(store, file, changes::add);
    }

    @AfterEach
    void tearDown() {
        file.close();
    }

    private static BlockOwnerHandlers.Observed place(String dimension, String player, String block) {
        return new BlockOwnerHandlers.Observed(true, dimension, 1, 64, 2, player, block, false, false);
    }

    private static BlockOwnerHandlers.Observed breakAt(String dimension, String player) {
        return new BlockOwnerHandlers.Observed(false, dimension, 1, 64, 2, player, "stone", false, false);
    }

    private List<BlockOwnerStore.Entry> entries(String world) {
        return store.snapshot(world, 0, 0).entries();
    }

    @Test
    void humanPlacementStoresTheConstantAndNeverTheName() throws IOException {
        handlers.observe(place(OVERWORLD, HUMAN_NAME, "stone"));

        List<BlockOwnerStore.Entry> stored = entries("world");
        assertEquals(1, stored.size());
        assertEquals(BlockOwnerHandlers.HUMAN, stored.get(0).owner());
        assertEquals("stone", stored.get(0).block());
        assertEquals(List.of(new BlockOwnerHandlers.Change("world", 1, 64, 2, "human")), changes);
        file.close();
        String text = Files.readString(dir.resolve("blockowner.log"));
        assertTrue(text.contains("human"), text);
        assertFalse(text.contains(HUMAN_NAME), "a human name reached the file");
    }

    @Test
    void agentPlacementStoresItsName() {
        handlers.observe(place(OVERWORLD, AGENT, "oak_planks"));

        assertEquals(AGENT, entries("world").get(0).owner());
        assertEquals("oak_planks", entries("world").get(0).block());
    }

    @Test
    void nonPlayerPlacementClearsThePosition() {
        handlers.observe(place(OVERWORLD, AGENT, "stone"));
        handlers.observe(place(OVERWORLD, null, "stone"));

        assertEquals(List.of(), entries("world"));
        assertEquals(null, changes.get(1).owner());
    }

    @Test
    void breakClearsTheEntryWhoeverBrokeIt() {
        handlers.observe(place(OVERWORLD, AGENT, "stone"));
        handlers.observe(breakAt(OVERWORLD, AGENT));
        assertEquals(List.of(), entries("world"));

        handlers.observe(place(OVERWORLD, HUMAN_NAME, "stone"));
        handlers.observe(breakAt(OVERWORLD, HUMAN_NAME));
        assertEquals(List.of(), entries("world"));
    }

    @Test
    void clientSideEventIsIgnored() {
        handlers.observe(new BlockOwnerHandlers.Observed(true, OVERWORLD, 1, 64, 2, AGENT, "stone", true, false));

        assertEquals(List.of(), entries("world"));
        assertEquals(List.of(), changes);
    }

    @Test
    void cancelledPlacementAndBreakAreIgnored() {
        handlers.observe(new BlockOwnerHandlers.Observed(true, OVERWORLD, 1, 64, 2, AGENT, "stone", false, true));
        assertEquals(List.of(), entries("world"));

        handlers.observe(place(OVERWORLD, AGENT, "stone"));
        handlers.observe(new BlockOwnerHandlers.Observed(false, OVERWORLD, 1, 64, 2, AGENT, "stone", false, true));
        assertEquals(AGENT, entries("world").get(0).owner());
        assertEquals(1, changes.size());
    }

    @Test
    void worldNameMapsTheThreeDimensions() {
        assertEquals("world", BlockOwnerHandlers.worldName("minecraft:overworld"));
        assertEquals("world_nether", BlockOwnerHandlers.worldName("minecraft:the_nether"));
        assertEquals("world_the_end", BlockOwnerHandlers.worldName("minecraft:the_end"));

        handlers.observe(place("minecraft:the_nether", AGENT, "stone"));
        handlers.observe(place("minecraft:the_end", AGENT, "stone"));
        assertEquals(AGENT, entries("world_nether").get(0).owner());
        assertEquals(AGENT, entries("world_the_end").get(0).owner());
        assertEquals(List.of(), entries("world"));
    }

    @Test
    void unknownDimensionIsIgnored() {
        assertNull(BlockOwnerHandlers.worldName("minecraft:the_end_custom"));
        assertNull(BlockOwnerHandlers.worldName(null));

        handlers.observe(place("mod:void_realm", AGENT, "stone"));
        handlers.observe(breakAt("mod:void_realm", AGENT));

        assertEquals(List.of(), changes);
        assertEquals(0, store.entryCount());
    }

    @Test
    void invalidBlockIsDroppedAndTheOwnerKept() {
        handlers.observe(place(OVERWORLD, AGENT, "Stone"));
        handlers.observe(place(OVERWORLD, AGENT, "minecraft:stone"));

        assertEquals(AGENT, store.snapshot("world", 0, 0).entries().get(0).owner());
        assertNull(store.snapshot("world", 0, 0).entries().get(0).block());
        assertEquals(AGENT, changes.get(1).owner());
    }
}
