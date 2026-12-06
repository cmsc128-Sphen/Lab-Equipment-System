const app = require('./app');

const { startNotificationWorker } = require('./notifications');

const { createShutdown } = require('./shutdown');

if (require.main === module) {
    try {
        // INFO before HTTP startup; the notification worker starts only when explicitly enabled.
        console.log(`[INFO] server.starting pid=${process.pid} at=${new Date().toISOString()}`);

        const port = Number(process.env.PORT || 3000);

        const host = process.env.HOST || '0.0.0.0';

        if (!Number.isInteger(port) || port < 0 || port > 65535) {
            throw new Error('PORT must be a valid TCP port.');
        }

        const worker = startNotificationWorker();

        const server = app.listen(port, host, () => {
            // INFO after the listener is ready; port identifies the local service.
            console.log(`[INFO] server.listening pid=${process.pid} port=${server.address().port} at=${new Date().toISOString()}`);
        });

        server.on('error', async () => {
            // CRITICAL when the listener fails; stop without exposing environment details.
            console.error('[CRITICAL] server.listen_failed nextAction=stop_service');

            process.exitCode = 1;

            try {
                await worker?.stop();
            } catch {
                // ERROR if SMTP cleanup fails after listener failure; never report successful shutdown.
                console.error('[ERROR] server.worker_stop_failed nextAction=review_uncertain_deliveries');
            }
        });

        const shutdown = createShutdown({ server, worker });

        process.once('SIGTERM', shutdown);

        process.once('SIGINT', shutdown);
    } catch {
        // CRITICAL for startup failure; configuration must be corrected before retrying.
        console.error('[CRITICAL] server.startup_failed check=server_env nextAction=stop_service');
        process.exitCode = 1;
    }
}

module.exports = app;
