const app = require('./app');

const { startNotificationWorker } = require('./notifications');

if (require.main === module) {
    try {
        // INFO before HTTP startup; the notification worker starts only when explicitly enabled.
        console.log(`[INFO] server.starting pid=${process.pid} at=${new Date().toISOString()}`);

        const port = Number(process.env.PORT || 3000);

        if (!Number.isInteger(port) || port < 0 || port > 65535) {
            throw new Error('PORT must be a valid TCP port.');
        }

        const worker = startNotificationWorker();

        const server = app.listen(port, () => {
            // INFO after the listener is ready; port identifies the local service.
            console.log(`[INFO] server.listening pid=${process.pid} port=${server.address().port} at=${new Date().toISOString()}`);
        });

        server.on('error', () => {
            void worker?.stop();

            // CRITICAL when the listener fails; stop without exposing environment details.
            console.error('[CRITICAL] server.listen_failed nextAction=stop_service');
            process.exitCode = 1;
        });

        function shutdown() {
            // INFO on a termination signal; stop accepting new requests and drain existing ones.
            console.log(`[INFO] server.stopping pid=${process.pid} at=${new Date().toISOString()}`);

            void worker?.stop();

            const shutdownTimeout = setTimeout(() => {
                // WARN if requests do not drain within ten seconds; close connections to finish shutdown.
                console.warn('[WARN] server.shutdown_timeout nextAction=close_connections');

                server.closeAllConnections();
            }, 10000);

            shutdownTimeout.unref();

            server.close(() => {
                clearTimeout(shutdownTimeout);

                // INFO after the listener drains successfully; the service can exit normally.
                console.log('[INFO] server.stopped');
            });
        }

        process.once('SIGTERM', shutdown);

        process.once('SIGINT', shutdown);
    } catch {
        // CRITICAL for startup failure; configuration must be corrected before retrying.
        console.error('[CRITICAL] server.startup_failed check=server_env nextAction=stop_service');
        process.exitCode = 1;
    }
}

module.exports = app;
