package dev.geldar.core.blockownerpublic;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.geldar.core.blockowner.BlockOwnerQueries;
import dev.geldar.core.blockowner.BlockOwnerResponder;
import dev.geldar.core.blockowner.OwnerCache;
import dev.geldar.core.blockowner.OwnerQueryService.Answer;
import dev.geldar.core.blockowner.OwnerSource.OwnedBlock;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;

/**
 * Calls the block-owner helpers from another package, the way the NeoForge mod does. If any of these members loses
 * its public modifier, this file stops compiling, which fails the build.
 */
class BlockOwnerPublicApiTest {

    @Test
    void parsesAValidQuery() {
        Optional<BlockOwnerQueries.Query> q = BlockOwnerQueries.parse("{\"world\":\"world_nether\",\"chunk_x\":-3,\"chunk_z\":7}");

        assertTrue(q.isPresent());
        assertEquals("world_nether", q.get().world());
        assertEquals(-3, q.get().chunkX());
        assertEquals(7, q.get().chunkZ());
    }

    @Test
    void rejectsMalformedQueries() {
        assertFalse(BlockOwnerQueries.parse("not json").isPresent());
        assertFalse(BlockOwnerQueries.parse("[]").isPresent());
        assertFalse(BlockOwnerQueries.parse("{\"world\":\"world\",\"chunk_x\":0,\"chunk_z\":0,\"extra\":1}").isPresent());
        assertFalse(BlockOwnerQueries.parse("{\"world\":\"\",\"chunk_x\":0,\"chunk_z\":0}").isPresent());
        assertFalse(BlockOwnerQueries.parse("{\"world\":\"world\",\"chunk_x\":1.5,\"chunk_z\":0}").isPresent());
        assertFalse(BlockOwnerQueries.parse("{\"world\":\"world\",\"chunk_x\":1875001,\"chunk_z\":0}").isPresent());
    }

    @Test
    void replyHasExactShapeWithTruncatedFlagAndOptionalBlock() {
        Answer answer = new Answer("world", 1, 2,
                List.of(new OwnedBlock(1, 64, 2, "alice", "stone"), new OwnedBlock(3, 5, 4, "bob")), true);

        JsonObject reply = JsonParser.parseString(BlockOwnerQueries.replyJson(answer)).getAsJsonObject();

        assertEquals(Set.of("world", "chunk_x", "chunk_z", "blocks", "truncated"), reply.keySet());
        assertEquals("world", reply.get("world").getAsString());
        assertEquals(1, reply.get("chunk_x").getAsInt());
        assertEquals(2, reply.get("chunk_z").getAsInt());
        assertTrue(reply.get("truncated").getAsBoolean());
        var blocks = reply.getAsJsonArray("blocks");
        assertEquals(2, blocks.size());
        JsonObject first = blocks.get(0).getAsJsonObject();
        assertEquals(Set.of("x", "y", "z", "owner", "block"), first.keySet());
        assertEquals("alice", first.get("owner").getAsString());
        assertEquals("stone", first.get("block").getAsString());
        JsonObject second = blocks.get(1).getAsJsonObject();
        assertEquals(Set.of("x", "y", "z", "owner"), second.keySet());
        assertEquals("bob", second.get("owner").getAsString());
    }

    @Test
    void failedAnswerIsEmptyAndTruncated() {
        JsonObject reply = JsonParser.parseString(
                BlockOwnerQueries.replyJson(new Answer("world", 0, 0, List.of(), true))).getAsJsonObject();

        assertEquals(0, reply.getAsJsonArray("blocks").size());
        assertTrue(reply.get("truncated").getAsBoolean());
    }

    @Test
    void changedJsonHasExactShapeAndNullOwnerWhenCleared() {
        OwnerCache.Pos pos = new OwnerCache.Pos("world", 10, 64, -5);

        JsonObject placed = JsonParser.parseString(BlockOwnerQueries.changedJson(pos, "alice")).getAsJsonObject();
        assertEquals(Set.of("world", "x", "y", "z", "owner"), placed.keySet());
        assertEquals("world", placed.get("world").getAsString());
        assertEquals(10, placed.get("x").getAsInt());
        assertEquals(64, placed.get("y").getAsInt());
        assertEquals(-5, placed.get("z").getAsInt());
        assertEquals("alice", placed.get("owner").getAsString());

        JsonObject cleared = JsonParser.parseString(BlockOwnerQueries.changedJson(pos, null)).getAsJsonObject();
        assertEquals(Set.of("world", "x", "y", "z", "owner"), cleared.keySet());
        JsonElement owner = cleared.get("owner");
        assertTrue(owner.isJsonNull());
    }

    @Test
    void responderIgnoresRequestsWithoutAReplyOrAValidBody() {
        List<String> replies = new ArrayList<>();
        // The service is not reached on these paths: no inbox, feed off, or a body that does not parse.
        BlockOwnerResponder off = new BlockOwnerResponder(null, (to, json) -> replies.add(json), () -> false);
        off.receive("_INBOX.a", "{\"world\":\"world\",\"chunk_x\":0,\"chunk_z\":0}");
        BlockOwnerResponder on = new BlockOwnerResponder(null, (to, json) -> replies.add(json), () -> true);
        on.receive(null, "{\"world\":\"world\",\"chunk_x\":0,\"chunk_z\":0}");
        on.receive("_INBOX.b", "garbage");

        assertTrue(replies.isEmpty());
    }
}
