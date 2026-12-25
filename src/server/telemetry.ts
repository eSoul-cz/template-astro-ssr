import type { IncomingMessage } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';

/**
 * OpenTelemetry is on when the deployment names a collector (`OTEL_EXPORTER_OTLP_ENDPOINT`) and does not switch it off
 * (`OTEL_SDK_DISABLED=true`). Everything else comes from the standard `OTEL_*` variables (service name, protocol,
 * signals); without them nothing of the SDK is loaded.
 */
export const telemetryEnabled = (env: NodeJS.ProcessEnv = process.env) =>
    Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT) && env.OTEL_SDK_DISABLED?.trim().toLowerCase() !== 'true';

/** The container's health check: `fetch` (user agent `node`) to the loopback address every 30 s, not a visitor. */
const isHealthCheck = (request: IncomingMessage) => {
    const address = request.socket.remoteAddress ?? '';
    const loopback = address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
    return loopback && request.headers['user-agent'] === 'node';
};

/**
 * Starts the OpenTelemetry SDK for the production server (`start.ts`), before it loads the built Astro server: traces
 * of the HTTP requests and of the outgoing `fetch` calls, HTTP and Node runtime metrics, all sent over OTLP. Returns
 * `undefined` when telemetry is off.
 */
export const startTelemetry = async () => {
    if (!telemetryEnabled()) return undefined;
    // Loaded only when on: a site without a collector does not pay for the SDK.
    const [{ startNodeSdk }, { HttpInstrumentation }, { UndiciInstrumentation }, { RuntimeNodeInstrumentation }] = await Promise.all([
        import('@opentelemetry/sdk-node'),
        import('@opentelemetry/instrumentation-http'),
        import('@opentelemetry/instrumentation-undici'),
        import('@opentelemetry/instrumentation-runtime-node'),
    ]);
    const sdk = startNodeSdk({
        instrumentations: [
            new HttpInstrumentation({ ignoreIncomingRequestHook: isHealthCheck }),
            new UndiciInstrumentation(),
            new RuntimeNodeInstrumentation(),
        ],
    });
    // The HTTP instrumentation patches `http` and `https` when they are required, and the Astro server imports them as
    // ESM, which it does not see. Requiring them here patches them (the servers' `emit`, `request`); the sync hands the
    // patched functions to the server's ESM imports. `fetch` and the runtime metrics need no patching.
    const require = createRequire(import.meta.url);
    require('node:http');
    require('node:https');
    syncBuiltinESMExports();
    return sdk;
};
