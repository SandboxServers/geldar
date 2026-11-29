package dev.geldar.neoforge;

import dev.geldar.core.blockowner.BlockOwnerPublisher;
import dev.geldar.core.blockowner.BlockOwnerResponder;
import dev.geldar.core.blockowner.NatsBlockOwnerLink;
import dev.geldar.core.blockowner.OwnerCache;
import dev.geldar.core.blockowner.OwnerQueryService;
import dev.geldar.core.blockowner.OwnerSource;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.logging.Logger;

/**
 * Runs the block-owner record over NATS while the server runs: the store answers {@code blockowner.query} on the
 * NATS thread's hand-off to a small lookup pool (never the server thread), and each placement or break is published
 * as {@code blockowner.changed} from the server tick. Off unless {@link BlockOwnerConfig#enabled()}. A failure to
 * start leaves the server running with the feature off and one operator line. {@link #stop()} closes the link and
 * flushes the file, and may be called twice.
 */
public final class BlockOwnerLifecycle {
    /** The NATS side of one link. The production one is core-common's {@link NatsBlockOwnerLink}; tests pass fakes. */
    public interface Link extends BlockOwnerResponder.Reply, AutoCloseable {
        void start(BiConsumer<String, String> onQuery);

        void changed(String json);

        @Override
        void close();
    }

    /** Opens the link. Construction must not throw for an outage; a throw is a start failure. */
    @FunctionalInterface
    public interface LinkFactory {
        Link open(String url, String shard, Function<String, String> setting, Logger log);
    }

    /** The data file, relative to the server directory as the export's config file is (see GeldarNeoForge). */
    public static final Path DEFAULT_FILE = Path.of("geldar", "blockowner.log");
    /** The Bukkit world names the Body asks for; the mapping in {@link BlockOwnerHandlers#worldName}. */
    static final Set<String> KNOWN_WORLDS = Set.of("world", "world_nether", "world_the_end");
    static final long LOOKUP_TIMEOUT_MS = 2_000L;
    private static final int LOOKUP_THREADS = 2;
    private static final int LOOKUP_QUEUE = 64;

    private final ExportConfig export;
    private final BlockOwnerConfig config;
    private final Path file;
    private final LinkFactory factory;
    private final OperatorSink sink;
    private final Logger log;
    private BlockOwnerFile owners;
    private BlockOwnerHandlers handlers;
    private BlockOwnerPublisher publisher;
    private ThreadPoolExecutor lookups;
    private Link link;
    private volatile boolean running;

    public BlockOwnerLifecycle(
            ExportConfig export, BlockOwnerConfig config, Path file, LinkFactory factory, OperatorSink sink) {
        this.export = export;
        this.config = config;
        this.file = file;
        this.factory = factory;
        this.sink = sink;
        this.log = OperatorLogBridge.loggerFor(sink);
    }

    /** The production link: core-common's NATS link, with the export's URL, shard and credentials. */
    public static LinkFactory natsLink() {
        return (url, shard, setting, log) -> {
            NatsBlockOwnerLink link = new NatsBlockOwnerLink(url, shard, setting, log);
            return new Link() {
                @Override
                public void start(BiConsumer<String, String> onQuery) {
                    link.start(onQuery);
                }

                @Override
                public void changed(String json) {
                    link.changed(json);
                }

                @Override
                public void reply(String replyTo, String json) {
                    link.reply(replyTo, json);
                }

                @Override
                public void close() {
                    link.close();
                }
            };
        };
    }

    /** The handlers the listeners feed; empty when the feature is off or failed to start. */
    public synchronized Optional<BlockOwnerHandlers> handlers() {
        return running ? Optional.of(handlers) : Optional.empty();
    }

    /** Starts only when the feature is on. Any failure closes what it opened and logs one line. */
    public synchronized void start() {
        if (!config.enabled() || running) {
            return;
        }
        try {
            ExportLifecycle.exposeCredentials(export);
            BlockOwnerStore store = new BlockOwnerStore(
                    config.maxChunks(), config.maxEntries(), BlockOwnerStore.MAX_REMEMBERED_EVICTIONS);
            Path parent = file.toAbsolutePath().getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            BlockOwnerFile openFile = new BlockOwnerFile(file, sink);
            owners = openFile;
            openFile.replay(store);
            lookups = new ThreadPoolExecutor(LOOKUP_THREADS, LOOKUP_THREADS, 0L, TimeUnit.MILLISECONDS,
                    new ArrayBlockingQueue<>(LOOKUP_QUEUE), BlockOwnerLifecycle::daemon);
            OwnerCache cache = new OwnerCache(System::currentTimeMillis);
            Link opened = factory.open(export.natsUrl(), export.shard(), MaintenanceLifecycle::setting, log);
            link = opened;
            publisher = new BlockOwnerPublisher(opened::changed, log);
            handlers = new BlockOwnerHandlers(store, openFile, change -> {
                OwnerCache.Pos pos = new OwnerCache.Pos(change.world(), change.x(), change.y(), change.z());
                cache.recordChange(pos, change.owner());
                publisher.changed(pos, change.owner());
            });
            OwnerQueryService service = new OwnerQueryService(
                    storeSource(store), cache, lookups, LOOKUP_TIMEOUT_MS, log);
            BlockOwnerResponder responder = new BlockOwnerResponder(service, opened, () -> running);
            running = true;
            opened.start(responder::receive);
            sink.info("geldar_neoforge block owner on, shard " + export.shard());
        } catch (RuntimeException | IOException e) {
            running = false;
            closeQuietly();
            sink.warn("geldar_neoforge block owner could not start (" + e.getClass().getSimpleName()
                    + "); the server runs without it");
        }
    }

    /** Called from the server tick: sends up to the publisher's per-tick cap. Never blocks. */
    public synchronized void tick() {
        if (running) {
            publisher.flush();
        }
    }

    /** Sends what is queued, closes the link, flushes the file. Idempotent; never throws. */
    public synchronized void stop() {
        if (!running) {
            return;
        }
        running = false;
        try {
            publisher.flush();
        } catch (RuntimeException e) {
            sink.warn("geldar_neoforge block owner did not flush cleanly (" + e.getClass().getSimpleName() + ")");
        }
        closeQuietly();
        sink.info("geldar_neoforge block owner stopped");
    }

    /** Releases everything this run opened. Each step is guarded so one failure cannot skip the next. */
    private void closeQuietly() {
        Link current = link;
        link = null;
        if (current != null) {
            try {
                current.close();
            } catch (RuntimeException e) {
                sink.warn("geldar_neoforge block owner link did not close cleanly (" + e.getClass().getSimpleName() + ")");
            }
        }
        if (lookups != null) {
            lookups.shutdown();
            lookups = null;
        }
        BlockOwnerFile openFile = owners;
        owners = null;
        if (openFile != null) {
            openFile.close();
        }
        handlers = null;
        publisher = null;
    }

    /** A store-backed source. A world this shard does not have, or a store that throws, answers incomplete. */
    static OwnerSource storeSource(BlockOwnerStore store) {
        return (world, chunkX, chunkZ) -> {
            if (!KNOWN_WORLDS.contains(world)) {
                return new OwnerSource.Owners(List.of(), true);
            }
            BlockOwnerStore.Snapshot snapshot = store.snapshot(world, chunkX, chunkZ);
            List<OwnerSource.OwnedBlock> blocks = snapshot.entries().stream()
                    .map(e -> new OwnerSource.OwnedBlock(e.x(), e.y(), e.z(), e.owner(), e.block()))
                    .toList();
            return new OwnerSource.Owners(blocks, snapshot.truncated());
        };
    }

    private static Thread daemon(Runnable task) {
        Thread thread = new Thread(task, "geldar-blockowner-lookup");
        thread.setDaemon(true);
        return thread;
    }
}
