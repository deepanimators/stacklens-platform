import { Queue, Worker, Job } from 'bullmq';
import { modelTrainer } from './model-trainer.js';
import { cacheService } from './cache-service.js';

// Redis connection options for BullMQ
const connectionOptions = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379'),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null, // Required for BullMQ
};

// Training Queue
export const trainingQueue = new Queue('ml-training', { connection: connectionOptions });

// Training Worker
const trainingWorker = new Worker(
    'ml-training',
    async (job: Job) => {
        const { modelName, userId } = job.data;

        console.log(`🚀 Starting background training job ${job.id}: ${modelName}`);

        // Update job progress
        await job.updateProgress(10);

        try {
            // Train the model
            const result = await modelTrainer.trainFromDatabase(modelName, userId);

            await job.updateProgress(90);

            // Invalidate cache after successful training
            if (result.success) {
                console.log(`🗑️  Invalidating cache after model training...`);
                await cacheService.invalidateAll();
            }

            await job.updateProgress(100);

            console.log(`✅ Training job ${job.id} completed: ${result.message}`);

            return result;
        } catch (error) {
            console.error(`❌ Training job ${job.id} failed:`, error);
            throw error;
        }
    },
    {
        connection: connectionOptions,
        concurrency: parseInt(process.env.QUEUE_CONCURRENCY || '2'),
    }
);

// Worker event handlers
trainingWorker.on('completed', (job) => {
    console.log(`✅ Job ${job.id} completed successfully`);
});

trainingWorker.on('failed', (job, err) => {
    console.error(`❌ Job ${job?.id} failed:`, err.message);
});

trainingWorker.on('error', (err) => {
    console.error('Worker error:', err);
});

/**
 * Add a model training job to the queue
 */
export async function queueModelTraining(
    modelName: string,
    userId: number
): Promise<string> {
    const job = await trainingQueue.add(
        'train-model',
        {
            modelName,
            userId,
        },
        {
            attempts: 3, // Retry up to 3 times
            backoff: {
                type: 'exponential',
                delay: 5000, // Start with 5 second delay
            },
            removeOnComplete: {
                age: 3600, // Keep completed jobs for 1 hour
                count: 100, // Keep last 100 completed jobs
            },
            removeOnFail: {
                age: 86400, // Keep failed jobs for 24 hours
            },
        }
    );

    console.log(`📋 Queued training job: ${job.id} for model: ${modelName}`);

    return job.id;
}

/**
 * Get job status and result
 */
export async function getJobStatus(jobId: string): Promise<{
    id: string;
    state: string;
    progress: number;
    result?: any;
    failedReason?: string;
}> {
    const job = await trainingQueue.getJob(jobId);

    if (!job) {
        throw new Error(`Job ${jobId} not found`);
    }

    const state = await job.getState();
    const progress = job.progress as number || 0;

    return {
        id: job.id!,
        state,
        progress,
        result: state === 'completed' ? job.returnvalue : undefined,
        failedReason: job.failedReason,
    };
}

/**
 * Get queue statistics
 */
export async function getQueueStats(): Promise<{
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
}> {
    const counts = await trainingQueue.getJobCounts();

    return {
        waiting: counts.waiting || 0,
        active: counts.active || 0,
        completed: counts.completed || 0,
        failed: counts.failed || 0,
        delayed: counts.delayed || 0,
    };
}

/**
 * Close queue and worker connections
 */
export async function closeQueue(): Promise<void> {
    await trainingWorker.close();
    await trainingQueue.close();
    console.log('👋 Queue service closed');
}

// Graceful shutdown
process.on('SIGTERM', async () => {
    console.log('SIGTERM received, closing queue...');
    await closeQueue();
    process.exit(0);
});

process.on('SIGINT', async () => {
    console.log('SIGINT received, closing queue...');
    await closeQueue();
    process.exit(0);
});
