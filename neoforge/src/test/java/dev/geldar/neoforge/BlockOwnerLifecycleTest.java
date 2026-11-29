package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The block-owner responder and changed events, driven through a fake link. No server, no NATS. */
class BlockOwnerLifecycleTest {
    private static final String AGENT = "ag_kestrel_01";
    private static final ExportConfig EXPORT = new ExportConfig(true, "nats://example.invalid:4222", "nf", null, null, 10);
    private static final BlockOwnerConfig ON = new BlockOwnerConfig(true, 4096, 1_000_000);
    private static final Set<String> REPLY_KEYS = Set.of("world", "chunk_x", "chunk_z", "blocks", "truncated");
    private static final Set<String> BLOCK_KEYS = Set.of("x", "y", "z", "owner", "block");
    private static final Set<String> CHANGED_KEYS = Set.of("world", "x", "y", "z", "owner");

    @TempDir
    Path dir;

    /** A link that records what it is asked to send and hands back the query callback. */
    static final class FakeLink implements BlockOwnerLifecycle.Link {
        final LinkedBlockingQueue<String[]> replies = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<String> changes = new LinkedBlockingQueue<>();
        final AtomicInteger closes = new AtomicInteger();
        volatile BiConsumer<String, String> onQuery;

        @Override
        public void start(BiConsumer<String, String> query) {
            onQuery = query;
        }

        @Override
        public void changed(String json) {
            changes.add(json);
        }

        @Override
        public void reply(String replyTo, String json) {
            replies.add(new String[] {replyTo, json});
        }

        @Override
        public void close() {
            closes.incrementAndGet();
        }
    }

    static final class RecordingSink implements OperatorSink {
        final List<String> lines = new CopyOnWriteArrayList<>();

        @Override
        public void info(String message) {
            lines.add("info " + message);
        }

        @Override
        public void warn(String message) {
            lines.add("warn " + message);
        }
    }

    private FakeLink link;
    private RecordingSink sink;
    private BlockOwnerLifecycle lifecycle;

    private void start(BlockOwnerConfig config, Path file) {
        link = new FakeLink();
        sink = new RecordingSink();
        lifecycle = new BlockOwnerLifecycle(EXPORT, config, file, (url, shard, setting, log) -> link, sink);
        lifecycle.start();
    }

    private void place(int x, int y, int z) {
        observe(true, x, y, z, AGENT);
    }

    private void breakAt(int x, int y, int z) {
        observe(false, x, y, z, AGENT);
    }

    private void observe(boolean placement, int x, int y, int z, String name) {
        lifecycle.handlers().orElseThrow().observe(
                new BlockOwnerHandlers.Observed(placement, "minecraft:overworld", x, y, z, name, "stone", false, false));
    }

    private static String query(String world, int chunkX, int chunkZ) {
        return "{\"world\":\"" + world + "\",\"chunk_x\":" + chunkX + ",\"chunk_z\":" + chunkZ + "}";
    }

    private JsonObject ask(String body) throws InterruptedException {
        link.onQuery.accept("_INBOX.test", body);
        String[] reply = link.replies.poll(5, TimeUnit.SECONDS);
        assertNotNull(reply, "no reply to a valid query");
        return JsonParser.parseString(reply[1]).getAsJsonObject();
    }

    @Test
    void answersAChunkWithItsPlacedBlocksInTheContractShape() throws Exception {
        start(ON, dir.resolve("blockowner.log"));
        place(1, 64, 2);
        place(3, 70, 4);

        JsonObject reply = ask(query("world", 0, 0));

        assertEquals(REPLY_KEYS, reply.keySet());
        assertEquals("world", reply.get("world").getAsString());
        assertEquals(0, reply.get("chunk_x").getAsInt());
        assertEquals(0, reply.get("chunk_z").getAsInt());
        assertTrue(reply.get("truncated").getAsJsonPrimitive().isBoolean());
        assertFalse(reply.get("truncated").getAsBoolean());
        JsonArray blocks = reply.getAsJsonArray("blocks");
        assertEquals(2, blocks.size());
        for (int i = 0; i < blocks.size(); i++) {
            JsonObject block = blocks.get(i).getAsJsonObject();
            assertTrue(block.keySet().containsAll(Set.of("x", "y", "z", "owner")));
            assertTrue(BLOCK_KEYS.containsAll(block.keySet()));
            assertEquals(AGENT, block.get("owner").getAsString());
            // The recent-change overlay (OwnerCache) may reply without a "block" key within 60 s of a
            // placement; when the key is present it must still be a well-formed block id.
            if (block.has("block")) {
                assertTrue(block.get("block").getAsString().matches("^[a-z0-9_]{1,64}$"));
            }
        }
        lifecycle.stop();
    }

    @Test
    void anUnknownWorldAnswersTruncatedAndAKnownEmptyWorldDoesNot() throws Exception {
        start(ON, dir.resolve("blockowner.log"));

        JsonObject unknown = ask(query("some_other_world", 0, 0));
        assertEquals(0, unknown.getAsJsonArray("blocks").size());
        assertTrue(unknown.get("truncated").getAsBoolean());

        JsonObject empty = ask(query("world_nether", 0, 0));
        assertEquals(0, empty.getAsJsonArray("blocks").size());
        assertFalse(empty.get("truncated").getAsBoolean());
        lifecycle.stop();
    }

    @Test
    void aMalformedRequestGetsNoReply() throws Exception {
        start(ON, dir.resolve("blockowner.log"));

        link.onQuery.accept("_INBOX.test", "{}");
        assertNull(link.replies.poll(300, TimeUnit.MILLISECONDS));

        JsonObject reply = ask(query("world", 0, 0));
        assertEquals(0, reply.getAsJsonArray("blocks").size());
        lifecycle.stop();
    }

    @Test
    void anEvictedChunkAnswersTruncatedNotEmpty() throws Exception {
        start(new BlockOwnerConfig(true, 1, 1_000_000), dir.resolve("blockowner.log"));
        place(1, 64, 2);
        place(100, 64, 2);

        // An evicted chunk may still list overlay blocks; what matters is that it says truncated,
        // because truncated makes every cell unknown to the Body rather than empty.
        JsonObject evicted = ask(query("world", 0, 0));
        assertTrue(evicted.get("truncated").getAsBoolean());

        JsonObject kept = ask(query("world", 6, 0));
        assertEquals(1, kept.getAsJsonArray("blocks").size());
        assertFalse(kept.get("truncated").getAsBoolean());
        lifecycle.stop();
    }

    @Test
    void aPlaceThenABreakPublishesTheOwnerThenNull() throws Exception {
        start(ON, dir.resolve("blockowner.log"));
        place(1, 64, 2);
        lifecycle.tick();
        String placed = link.changes.poll(5, TimeUnit.SECONDS);
        assertNotNull(placed);
        JsonObject first = JsonParser.parseString(placed).getAsJsonObject();
        assertEquals(CHANGED_KEYS, first.keySet());
        assertEquals("world", first.get("world").getAsString());
        assertEquals(1, first.get("x").getAsInt());
        assertEquals(64, first.get("y").getAsInt());
        assertEquals(2, first.get("z").getAsInt());
        assertEquals(AGENT, first.get("owner").getAsString());

        breakAt(1, 64, 2);
        lifecycle.tick();
        String broken = link.changes.poll(5, TimeUnit.SECONDS);
        assertNotNull(broken);
        JsonObject second = JsonParser.parseString(broken).getAsJsonObject();
        assertEquals(CHANGED_KEYS, second.keySet());
        assertTrue(second.get("owner").isJsonNull());
        lifecycle.stop();
    }

    @Test
    void aHumanPlacementIsRecordedAsHumanAndTheNameNeverAppears() throws Exception {
        start(ON, dir.resolve("blockowner.log"));
        observe(true, 1, 64, 2, "Steve");
        lifecycle.tick();
        String changed = link.changes.poll(5, TimeUnit.SECONDS);
        assertNotNull(changed);
        assertFalse(changed.contains("Steve"));
        assertEquals("human", JsonParser.parseString(changed).getAsJsonObject().get("owner").getAsString());
        lifecycle.stop();
    }

    @Test
    void stopIsCleanAndIdempotent() {
        start(ON, dir.resolve("blockowner.log"));
        lifecycle.stop();
        lifecycle.stop();
        assertEquals(1, link.closes.get());
        assertTrue(lifecycle.handlers().isEmpty());
        assertEquals(1, sink.lines.stream().filter(l -> l.contains("block owner stopped")).count());
    }

    @Test
    void aRestartReplaysThePlacementsFromTheFile() throws Exception {
        Path file = dir.resolve("blockowner.log");
        start(ON, file);
        place(1, 64, 2);
        lifecycle.stop();

        start(ON, file);
        JsonObject reply = ask(query("world", 0, 0));
        assertEquals(1, reply.getAsJsonArray("blocks").size());
        assertEquals(AGENT, reply.getAsJsonArray("blocks").get(0).getAsJsonObject().get("owner").getAsString());
        lifecycle.stop();
    }

    @Test
    void aDisabledFeatureNeverOpensTheLink() {
        AtomicBoolean opened = new AtomicBoolean();
        RecordingSink quiet = new RecordingSink();
        BlockOwnerLifecycle off = new BlockOwnerLifecycle(
                EXPORT, BlockOwnerConfig.disabled(), dir.resolve("blockowner.log"),
                (url, shard, setting, log) -> {
                    opened.set(true);
                    return new FakeLink();
                },
                quiet);
        off.start();
        off.stop();
        assertFalse(opened.get());
        assertTrue(off.handlers().isEmpty());
    }

    @Test
    void aStartFailureLeavesTheServerRunningWithOneLineWithoutNameOrPosition() {
        sink = new RecordingSink();
        BlockOwnerLifecycle failing = new BlockOwnerLifecycle(
                EXPORT, ON, dir.resolve("blockowner.log"),
                (url, shard, setting, log) -> {
                    throw new IllegalStateException("cannot reach nats for " + AGENT + " at 1 64 2");
                },
                sink);
        failing.start();
        assertTrue(failing.handlers().isEmpty());
        failing.stop();

        List<String> warnings = sink.lines.stream().filter(l -> l.startsWith("warn ")).toList();
        assertEquals(1, warnings.size());
        assertFalse(warnings.get(0).contains(AGENT));
        assertFalse(warnings.get(0).contains("64"));
        assertTrue(warnings.get(0).contains("IllegalStateException"));
    }
}
