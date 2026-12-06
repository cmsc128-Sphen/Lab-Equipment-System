// Keep signal handling separate so shutdown ordering can be verified without sending real mail.
function createShutdown({ server, worker, drainMs = 10000 }) {
    let stopping;

    return function shutdown() {
        if (stopping) return stopping;

        // INFO when shutdown begins; repeat signals reuse the same drain operation.
        console.log('[INFO] server.stopping');

        const httpStopped = new Promise((resolve) => {
            const timeout = setTimeout(() => {
                // WARN when HTTP requests exceed the drain limit; mail acknowledgement still gets awaited.
                console.warn('[WARN] server.shutdown_timeout nextAction=close_http_connections');

                server.closeAllConnections();
            }, drainMs);

            server.close(() => {
                clearTimeout(timeout);

                resolve();
            });
        });

        stopping = Promise.all([httpStopped, worker?.stop()]).then(() => {
            // INFO only after both HTTP and Gmail/queue acknowledgement have settled.
            console.log('[INFO] server.stopped');
        }).catch(() => {
            // ERROR when resource cleanup failed; the host should restart and review uncertain deliveries.
            console.error('[ERROR] server.shutdown_failed nextAction=review_uncertain_deliveries');

            process.exitCode = 1;
        });

        return stopping;
    };
}

module.exports = { createShutdown };
