package dev.geldar.neoforge;

import java.util.function.Consumer;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.LevelAccessor;
import net.minecraft.world.level.block.state.BlockState;
import net.neoforged.neoforge.event.level.BlockEvent;
import net.neoforged.neoforge.event.level.block.BreakBlockEvent;
import net.neoforged.neoforge.event.tick.ServerTickEvent;

/**
 * Feeds the owner record from two NeoForge events: a block placed ({@code EntityPlaceEvent}, which also carries
 * {@code EntityMultiPlaceEvent} as a subclass) and a block broken ({@code BreakBlockEvent}). Registers nothing unless
 * the block-owner config is on. Each listener only reads the event and calls {@link BlockOwnerHandlers#observe}; the
 * rules live there. Nothing here touches the network.
 */
public final class BlockOwnerListeners {
    private BlockOwnerListeners() {}

    /** Registers the two listeners if the block-owner record is on. */
    public static void install(
            BlockOwnerConfig config, ExportListeners.Bus bus, BlockOwnerHandlers handlers, OperatorSink sink) {
        if (!config.enabled()) {
            return;
        }
        bus.listen(BlockEvent.EntityPlaceEvent.class, guarded(sink, "blockowner place", event -> {
            Entity entity = event.getEntity();
            String name = entity instanceof ServerPlayer player ? NeoForgeFacts.playerName(player) : null;
            BlockPos at = event.getPos();
            handlers.observe(observed(true, event.getLevel(), at, name, event.getPlacedBlock(), event.isCanceled()));
        }));
        bus.listen(BreakBlockEvent.class, guarded(sink, "blockowner break", event -> {
            Player player = event.getPlayer();
            String name = player instanceof ServerPlayer serverPlayer ? NeoForgeFacts.playerName(serverPlayer) : null;
            BlockPos at = event.getPos();
            handlers.observe(observed(false, event.getLevel(), at, name, event.getState(), event.isCanceled()));
        }));
    }

    /** Sends the queued {@code changed} events from the server tick, the only place the publisher is flushed. */
    public static void installTick(BlockOwnerLifecycle lifecycle, ExportListeners.Bus bus, OperatorSink sink) {
        bus.listen(ServerTickEvent.Post.class, guarded(sink, "blockowner tick", event -> lifecycle.tick()));
    }

    private static BlockOwnerHandlers.Observed observed(
            boolean placement, LevelAccessor level, BlockPos at, String playerName, BlockState state, boolean cancelled) {
        String dimension = level instanceof Level world ? world.dimension().identifier().toString() : null;
        return new BlockOwnerHandlers.Observed(
                placement,
                dimension,
                at.getX(),
                at.getY(),
                at.getZ(),
                playerName,
                state == null ? null : state.getBlock().builtInRegistryHolder().key().identifier().getPath(),
                level.isClientSide(),
                cancelled);
    }

    /** Wraps a listener so an exception in it is logged and never reaches the game bus. Same as ExportListeners. */
    private static <E> Consumer<E> guarded(OperatorSink sink, String name, Consumer<E> handler) {
        return event -> {
            try {
                handler.accept(event);
            } catch (RuntimeException e) {
                sink.warn("geldar_neoforge " + name + " listener failed (" + e.getClass().getSimpleName() + ")");
            }
        };
    }
}
