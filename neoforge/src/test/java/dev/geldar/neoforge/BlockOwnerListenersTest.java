package dev.geldar.neoforge;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import net.neoforged.bus.api.Event;
import net.neoforged.neoforge.event.level.BlockEvent;
import net.neoforged.neoforge.event.level.block.BreakBlockEvent;
import org.junit.jupiter.api.Test;

class BlockOwnerListenersTest {
    private final List<Class<?>> registered = new ArrayList<>();
    private final ExportListeners.Bus bus = new ExportListeners.Bus() {
        @Override
        public <E extends Event> void listen(Class<E> type, Consumer<E> handler) {
            registered.add(type);
        }
    };
    private final OperatorSink sink = new OperatorSink() {
        @Override
        public void info(String message) {}

        @Override
        public void warn(String message) {}
    };
    /** No event is fired in these tests, so the handlers need no store or file. */
    private final BlockOwnerHandlers handlers = new BlockOwnerHandlers(new BlockOwnerStore(), null, change -> {});

    @Test
    void offRegistersNothing() {
        BlockOwnerListeners.install(BlockOwnerConfig.disabled(), bus, handlers, sink);

        assertEquals(List.of(), registered);
    }

    @Test
    void onRegistersExactlyThePlaceAndBreakListeners() {
        BlockOwnerListeners.install(new BlockOwnerConfig(true, 4096, 1_000_000), bus, handlers, sink);

        assertEquals(List.of(BlockEvent.EntityPlaceEvent.class, BreakBlockEvent.class), registered);
    }
}
