/**
 * Process-scoped startup work.
 *
 * Next calls `register` once per server instance, before it serves a request.
 * That makes it the only place in this app where a background schedule can
 * live: a route module has no such guarantee — it can be instantiated more than
 * once and gets no shutdown hook — so anything periodic started from one is
 * really started per instantiation.
 *
 * `register` must return before the server is ready, so nothing here may block
 * on I/O. Starting a timer does not.
 *
 * This file is compiled for BOTH runtimes, and Next statically analyses the Edge
 * copy for Node-only APIs. Keep the dynamic import inside the positive
 * `NEXT_RUNTIME` branch so the compiler can remove the entire branch from
 * the Edge bundle. The schedules and signal handlers live in the Node module.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNodeInstrumentation } = await import('@/lib/server/instrumentation-node');
    await registerNodeInstrumentation();
  }
}
