package dev.geldar.neoforge;

import dev.geldar.core.EventEnvelope;
import java.util.function.Consumer;

/**
 * Decides what one block placement or break does to the owner record, and applies it to the store and the file.
 * Pure Java: no NeoForge type is named here, so the rules are tested without a server.
 *
 * <p>An agent (a life id, see {@link EventEnvelope#isLifeId}) is stored by name. Any other player is stored as
 * {@link #HUMAN}: a human's name never reaches the store, the file or a {@link Change}. A break, or a place by a
 * non-player, clears the position. A client-side or cancelled event is ignored, and so is an unknown dimension.
 */
public final class BlockOwnerHandlers {
    /** The owner stored for any player who is not an agent: the rule needs only "someone else's block". */
    public static final String HUMAN = "human";

    /**
     * One placement or break as the listener saw it. {@code playerName} is null for a non-player, {@code blockId} is
     * the registry path without the namespace (null when unknown).
     */
    public record Observed(
            boolean placement,
            String dimensionId,
            int x,
            int y,
            int z,
            String playerName,
            String blockId,
            boolean clientSide,
            boolean cancelled) {}

    /** A store change for the {@code changed} callback; {@code owner} is null when the position was cleared. */
    public record Change(String world, int x, int y, int z, String owner) {}

    private final BlockOwnerStore store;
    private final BlockOwnerFile file;
    private final Consumer<Change> changed;

    public BlockOwnerHandlers(BlockOwnerStore store, BlockOwnerFile file, Consumer<Change> changed) {
        this.store = store;
        this.file = file;
        this.changed = changed;
    }

    /**
     * The Bukkit world name golem asks for, for a dimension id: {@code minecraft:overworld} is {@code world}, and its
     * siblings are {@code world_nether} and {@code world_the_end}. Null for any other dimension.
     */
    public static String worldName(String dimensionId) {
        if (dimensionId == null) {
            return null;
        }
        return switch (dimensionId) {
            case "minecraft:overworld" -> "world";
            case "minecraft:the_nether" -> "world_nether";
            case "minecraft:the_end" -> "world_the_end";
            default -> null;
        };
    }

    /** The owner a placement by this player records: the agent's name, or {@link #HUMAN}. Null for a non-player. */
    public static String ownerOf(String playerName) {
        if (playerName == null) {
            return null;
        }
        return EventEnvelope.isLifeId(playerName) ? playerName : HUMAN;
    }

    /** Applies one observed placement or break. Store first, then the file, then the {@code changed} callback. */
    public void observe(Observed event) {
        if (event.clientSide() || event.cancelled()) {
            return;
        }
        String world = worldName(event.dimensionId());
        if (world == null) {
            return;
        }
        String owner = event.placement() ? ownerOf(event.playerName()) : null;
        String block = owner == null ? null : BlockOwnerStore.normalizeBlock(event.blockId());
        if (owner == null) {
            store.clear(world, event.x(), event.y(), event.z());
        } else {
            store.place(world, event.x(), event.y(), event.z(), owner, block);
        }
        file.append(world, event.x(), event.y(), event.z(), owner, block);
        changed.accept(new Change(world, event.x(), event.y(), event.z(), owner));
    }
}
