package dev.geldar.neoforge;

/** Operator-facing log lines. Never agent-visible: they go to the server log only. */
public interface OperatorSink {
    void info(String message);

    void warn(String message);

    /** Logs {@code message} with the cause; a sink that can log a stack trace overrides this. */
    default void warn(String message, Throwable cause) {
        warn(message);
    }
}
