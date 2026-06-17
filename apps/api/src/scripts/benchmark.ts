
import 'dotenv/config';
import { suggestor } from '../services/suggestor';
import { performance } from 'perf_hooks';

async function runBenchmark() {
    console.log('Starting AI Suggestor benchmark...');
    console.log('Warmup phase...');

    const errorSample = {
        id: 999999,
        message: "Benchmark Error: NullPointerException in payment processing",
        errorType: "RuntimeError",
        severity: "high",
        timestamp: new Date(),
        source: "benchmark_script",
        fullText: "java.lang.NullPointerException: Attempt to invoke virtual method 'String.length()' on a null object reference at com.stacklens.payment.Processor.process(Processor.java:42)",
        userId: 1,
        projectId: 1,
        storeNumber: "BENCH-001",
        kioskNumber: "K-001",
        mlConfidence: 0.85,
        stackTrace: "at com.stacklens.payment.Processor.process(Processor.java:42)\n    at com.stacklens.api.Controller.handle(Controller.java:15)"
    };

    // Warmup
    try {
        await suggestor.getSuggestion(errorSample as any);
        console.log('Warmup complete.');
    } catch (error) {
        console.warn('Warmup failed (might be DB connection or cold start):', error);
    }

    const iterations = 20;
    const latencies: number[] = [];

    console.log(`Running ${iterations} iterations...`);

    const startTotal = performance.now();

    for (let i = 0; i < iterations; i++) {
        const iterStart = performance.now();
        // Slightly vary message to avoid pure cache hits if we want to test logic, 
        // BUT verifying cache hit speed is also valuable.
        // Let's alternate: even = new (mutated), odd = same (cache test)
        // Actually, let's keep it same to test CACHING performance primarily, 
        // as that was a key optimization.
        // IF we want to test generation speed, we should disable cache or vary inputs.
        // Let's vary input for first 10, keep same for next 10?
        // Simpler: Just run it. If cache works, it should be fast.

        // Mutate ID to force cache miss if we want.
        // suggestor.getSuggestion uses cacheService.getSuggestion(error), which uses error contents for hash?
        // If I change error message, hash changes.

        const currentError = { ...errorSample, id: 999900 + i };

        await suggestor.getSuggestion(currentError as any);

        const iterEnd = performance.now();
        const duration = iterEnd - iterStart;
        latencies.push(duration);

        if (duration > 100) process.stdout.write('!'); // Slow
        else process.stdout.write('.'); // Fast
    }

    const endTotal = performance.now();
    const totalTime = endTotal - startTotal;
    const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const minLatency = Math.min(...latencies);
    const maxLatency = Math.max(...latencies);
    // Sort for p95
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)];

    console.log('\n\nBenchmark Results:');
    console.log('------------------------------------------------');
    console.log(`Total Time:       ${totalTime.toFixed(2)} ms`);
    console.log(`Iterations:       ${iterations}`);
    console.log(`Average Latency:  ${avgLatency.toFixed(2)} ms`);
    console.log(`Min Latency:      ${minLatency.toFixed(2)} ms`);
    console.log(`Max Latency:      ${maxLatency.toFixed(2)} ms`);
    console.log(`P95 Latency:      ${p95.toFixed(2)} ms`);
    console.log(`Throughput:       ${(iterations / (totalTime / 1000)).toFixed(2)} req/sec`);
    console.log('------------------------------------------------');

    process.exit(0);
}

runBenchmark().catch((err) => {
    console.error('Benchmark failed:', err);
    process.exit(1);
});
