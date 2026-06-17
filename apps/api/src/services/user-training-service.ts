/**
 * User Training Service
 * Manages user training progress and module completion
 */

import { db } from '../database/db.js';
import { userTraining, trainingModules } from '@shared/postgres-schema';
import { eq, and, desc } from 'drizzle-orm';

export interface TrainingProgressData {
    userId: number;
    moduleId: number;
    progress?: number;
    score?: number;
}

export class UserTrainingService {
    /**
     * Enroll user in a training module
     */
    async enrollUser(userId: number, moduleId: number) {
        // Check if already enrolled
        const existing = await db
            .select()
            .from(userTraining)
            .where(
                and(
                    eq(userTraining.userId, userId),
                    eq(userTraining.moduleId, moduleId)
                )
            );

        if (existing.length > 0) {
            console.log(`[UserTrainingService] User ${userId} already enrolled in module ${moduleId}`);
            return existing[0];
        }

        const [enrollment] = await db.insert(userTraining).values({
            userId,
            moduleId,
            progress: 0,
            completed: false,
        }).returning();

        console.log(`[UserTrainingService] Enrolled user ${userId} in module ${moduleId}`);
        return enrollment;
    }

    /**
     * Update training progress
     */
    async updateProgress(userId: number, moduleId: number, progress: number, score?: number) {
        const updateData: any = {
            progress: Math.min(100, Math.max(0, progress)), // Clamp between 0-100
        };

        if (score !== undefined) {
            updateData.score = score;
        }

        // Mark as completed if progress is 100%
        if (progress >= 100) {
            updateData.completed = true;
            updateData.completedAt = new Date();
        }

        const [updated] = await db
            .update(userTraining)
            .set(updateData)
            .where(
                and(
                    eq(userTraining.userId, userId),
                    eq(userTraining.moduleId, moduleId)
                )
            )
            .returning();

        console.log(`[UserTrainingService] Updated progress for user ${userId}, module ${moduleId}: ${progress}%`);
        return updated;
    }

    /**
     * Complete a training module
     */
    async completeModule(userId: number, moduleId: number, score: number) {
        return this.updateProgress(userId, moduleId, 100, score);
    }

    /**
     * Get user's progress for a specific module
     */
    async getModuleProgress(userId: number, moduleId: number) {
        const [progress] = await db
            .select()
            .from(userTraining)
            .where(
                and(
                    eq(userTraining.userId, userId),
                    eq(userTraining.moduleId, moduleId)
                )
            );

        return progress;
    }

    /**
     * Get all training progress for a user
     */
    async getUserProgress(userId: number) {
        const progress = await db
            .select()
            .from(userTraining)
            .where(eq(userTraining.userId, userId))
            .orderBy(desc(userTraining.startedAt));

        return progress;
    }

    /**
     * Get training history (completed modules)
     */
    async getUserTrainingHistory(userId: number) {
        const history = await db
            .select()
            .from(userTraining)
            .where(
                and(
                    eq(userTraining.userId, userId),
                    eq(userTraining.completed, true)
                )
            )
            .orderBy(desc(userTraining.completedAt));

        return history;
    }

    /**
     * Get module completion rate for a user
     */
    async getModuleCompletionRate(userId: number) {
        const allProgress = await this.getUserProgress(userId);

        if (allProgress.length === 0) {
            return {
                totalModules: 0,
                completedModules: 0,
                completionRate: 0,
                averageScore: 0,
            };
        }

        const completed = allProgress.filter(p => p.completed);
        const scores = completed
            .map(p => p.score)
            .filter(s => s !== null && s !== undefined) as number[];

        return {
            totalModules: allProgress.length,
            completedModules: completed.length,
            completionRate: (completed.length / allProgress.length) * 100,
            averageScore: scores.length > 0
                ? scores.reduce((sum, s) => sum + s, 0) / scores.length
                : 0,
            inProgress: allProgress.filter(p => !p.completed && p.progress > 0).length,
            notStarted: allProgress.filter(p => p.progress === 0).length,
        };
    }

    /**
     * Get users enrolled in a module
     */
    async getModuleEnrollments(moduleId: number) {
        const enrollments = await db
            .select()
            .from(userTraining)
            .where(eq(userTraining.moduleId, moduleId))
            .orderBy(desc(userTraining.startedAt));

        return enrollments;
    }

    /**
     * Get module completion statistics
     */
    async getModuleStats(moduleId: number) {
        const enrollments = await this.getModuleEnrollments(moduleId);

        if (enrollments.length === 0) {
            return {
                totalEnrollments: 0,
                completed: 0,
                inProgress: 0,
                notStarted: 0,
                completionRate: 0,
                averageScore: 0,
                averageProgress: 0,
            };
        }

        const completed = enrollments.filter(e => e.completed);
        const inProgress = enrollments.filter(e => !e.completed && e.progress > 0);
        const notStarted = enrollments.filter(e => e.progress === 0);

        const scores = completed
            .map(e => e.score)
            .filter(s => s !== null && s !== undefined) as number[];

        const totalProgress = enrollments.reduce((sum, e) => sum + (e.progress || 0), 0);

        return {
            totalEnrollments: enrollments.length,
            completed: completed.length,
            inProgress: inProgress.length,
            notStarted: notStarted.length,
            completionRate: (completed.length / enrollments.length) * 100,
            averageScore: scores.length > 0
                ? scores.reduce((sum, s) => sum + s, 0) / scores.length
                : 0,
            averageProgress: totalProgress / enrollments.length,
        };
    }
}

// Export singleton instance
export const userTrainingService = new UserTrainingService();
