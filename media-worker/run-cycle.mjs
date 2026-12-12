// Import-safe orchestration: caught cleanup/source failures are still failed
// scans for monitoring. Production behavior (continue sources, abort listing
// failures) and the original diagnostic logs are preserved.
export function createWorkerCycle({ monitor, cleanup, listSources, processSource, log, logFailure }) {
  return async function runCycle() {
    monitor.beginScan();
    try {
      try {
        await cleanup();
      } catch (error) {
        monitor.failure("cleanup");
        logFailure("cleanup", null, error);
      }
      monitor.activity("listing");
      const sources = await listSources();
      log(`Scanning ${sources.length} video master${sources.length === 1 ? "" : "s"}.`);
      for (const source of sources) {
        monitor.beginSource();
        try {
          await processSource(source);
        } catch (error) {
          monitor.failure("source");
          logFailure("source", source, error);
        } finally {
          monitor.endSource();
        }
      }
    } catch (error) {
      monitor.failure("scan");
      throw error;
    } finally {
      monitor.endScan();
    }
  };
}
