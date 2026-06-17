/**
 * ML Training Service
 * Manages ML model training sessions and tracks training progress
 */

import { db } from '../database/db.js';
import { modelTrainingSessions, mlModels } from '@shared/postgres-schema';
import { eq, desc } from 'drizzle-orm';

export interface TrainingSessionData {
    modelId: number;
    sessionName: string;
    trainingData: {
        datasetSize: number;
        features: string[];
        targetVariable: string;
        splitRatio?: { train: number; test: number; validation?: number };
    };
    hyperparameters?: {
        learningRate?: number;
        epochs?: number;
        batchSize?: number;
        [key: string]: any;
    };
    initiatedBy: number;
}

export interface TrainingMetrics {
    accuracy?: number;
    precision?: number;
    recall?: number;
    f1Score?: number;
    loss?: number;
    valAccuracy?: number;
    valLoss?: number;
    confusionMatrix?: number[][];
    [key: string]: any;
}

export class MLTrainingService {
    /**
     * Create a new training session
     */
    async createTrainingSession(data: TrainingSessionData) {
        const [session] = await db.insert(modelTrainingSessions).values({
            modelId: data.modelId,
            sessionName: data.sessionName,
            trainingData: data.trainingData,
            hyperparameters: data.hyperparameters || {},
            status: 'pending',
            initiatedBy: data.initiatedBy,
        }).returning();

        console.log(`[MLTrainingService] Created training session: ${session.id}`);
        return session;
    }

    /**
     * Update training session status and metrics
     */
    async updateTrainingSession(
        sessionId: number,
        updates: {
            status?: 'pending' | 'running' | 'completed' | 'failed';
            metrics?: TrainingMetrics;
            completedAt?: Date;
        }
    ) {
        const updateData: any = {};

        if (updates.status) {
            updateData.status = updates.status;
        }

        if (updates.metrics) {
            updateData.metrics = updates.metrics;
        }

        if (updates.completedAt) {
            updateData.completedAt = updates.completedAt;
        }

        const [updated] = await db
            .update(modelTrainingSessions)
            .set(updateData)
            .where(eq(modelTrainingSessions.id, sessionId))
            .returning();

        console.log(`[MLTrainingService] Updated training session ${sessionId}: ${updates.status || 'metrics updated'}`);
        return updated;
    }

    /**
     * Get training session by ID
     */
    async getTrainingSession(sessionId: number) {
        const [session] = await db
            .select()
            .from(modelTrainingSessions)
            .where(eq(modelTrainingSessions.id, sessionId));

        return session;
    }

    /**
     * List training sessions for a model
     */
    async listTrainingSessions(modelId?: number, limit: number = 50) {
        let query = db
            .select()
            .from(modelTrainingSessions)
            .orderBy(desc(modelTrainingSessions.startedAt))
            .limit(limit);

        if (modelId) {
            query = query.where(eq(modelTrainingSessions.modelId, modelId)) as any;
        }

        const sessions = await query;
        return sessions;
    }

    /**
     * Get training sessions by user
     */
    async getUserTrainingSessions(userId: number, limit: number = 50) {
        const sessions = await db
            .select()
            .from(modelTrainingSessions)
            .where(eq(modelTrainingSessions.initiatedBy, userId))
            .orderBy(desc(modelTrainingSessions.startedAt))
            .limit(limit);

        return sessions;
    }

    /**
     * Complete a training session
     */
    async completeTrainingSession(sessionId: number, metrics: TrainingMetrics) {
        return this.updateTrainingSession(sessionId, {
            status: 'completed',
            metrics,
            completedAt: new Date(),
        });
    }

    /**
     * Mark training session as failed
     */
    async failTrainingSession(sessionId: number, errorMessage: string) {
        return this.updateTrainingSession(sessionId, {
            status: 'failed',
            metrics: { error: errorMessage },
            completedAt: new Date(),
        });
    }

    /**
     * Get training statistics for a model
     */
    async getModelTrainingStats(modelId: number) {
        const sessions = await db
            .select()
            .from(modelTrainingSessions)
            .where(eq(modelTrainingSessions.modelId, modelId));

        const stats = {
            totalSessions: sessions.length,
            completed: sessions.filter(s => s.status === 'completed').length,
            failed: sessions.filter(s => s.status === 'failed').length,
            running: sessions.filter(s => s.status === 'running').length,
            pending: sessions.filter(s => s.status === 'pending').length,
            averageAccuracy: 0,
            bestAccuracy: 0,
            latestSession: sessions[0],
        };

        const completedSessions = sessions.filter(s => s.status === 'completed' && s.metrics);
        if (completedSessions.length > 0) {
            const accuracies = completedSessions
                .map(s => (s.metrics as TrainingMetrics)?.accuracy)
                .filter(a => a !== undefined) as number[];

            if (accuracies.length > 0) {
                stats.averageAccuracy = accuracies.reduce((sum, acc) => sum + acc, 0) / accuracies.length;
                stats.bestAccuracy = Math.max(...accuracies);
            }
        }

        return stats;
    }
}

// Export singleton instance
export const mlTrainingService = new MLTrainingService();
