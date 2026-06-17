/**
 * ML Deployment Service
 * Manages ML model deployments and tracks deployment history
 */

import { db } from '../database/db.js';
import { modelDeployments, mlModels } from '@shared/postgres-schema';
import { eq, desc, and } from 'drizzle-orm';

export interface DeploymentData {
    modelId: number;
    deploymentName: string;
    environment: 'development' | 'staging' | 'production';
    deployedBy: number;
}

export class MLDeploymentService {
    /**
     * Create a new deployment
     */
    async createDeployment(data: DeploymentData) {
        // Check if there's an active deployment in this environment
        const existingDeployments = await db
            .select()
            .from(modelDeployments)
            .where(
                and(
                    eq(modelDeployments.environment, data.environment),
                    eq(modelDeployments.status, 'active')
                )
            );

        // Mark existing deployments as inactive
        for (const deployment of existingDeployments) {
            await db
                .update(modelDeployments)
                .set({ status: 'inactive' })
                .where(eq(modelDeployments.id, deployment.id));
        }

        // Create new deployment
        const [deployment] = await db.insert(modelDeployments).values({
            modelId: data.modelId,
            deploymentName: data.deploymentName,
            environment: data.environment,
            status: 'active',
            deployedBy: data.deployedBy,
        }).returning();

        console.log(`[MLDeploymentService] Created deployment: ${deployment.id} in ${data.environment}`);
        return deployment;
    }

    /**
     * Update deployment status
     */
    async updateDeploymentStatus(
        deploymentId: number,
        status: 'pending' | 'active' | 'inactive' | 'failed'
    ) {
        const [updated] = await db
            .update(modelDeployments)
            .set({ status })
            .where(eq(modelDeployments.id, deploymentId))
            .returning();

        console.log(`[MLDeploymentService] Updated deployment ${deploymentId} status to ${status}`);
        return updated;
    }

    /**
     * Get deployment by ID
     */
    async getDeployment(deploymentId: number) {
        const [deployment] = await db
            .select()
            .from(modelDeployments)
            .where(eq(modelDeployments.id, deploymentId));

        return deployment;
    }

    /**
     * Get active deployment for an environment
     */
    async getActiveDeployment(environment: 'development' | 'staging' | 'production') {
        const [deployment] = await db
            .select()
            .from(modelDeployments)
            .where(
                and(
                    eq(modelDeployments.environment, environment),
                    eq(modelDeployments.status, 'active')
                )
            )
            .orderBy(desc(modelDeployments.deployedAt))
            .limit(1);

        return deployment;
    }

    /**
     * Get all active deployments
     */
    async getActiveDeployments() {
        const deployments = await db
            .select()
            .from(modelDeployments)
            .where(eq(modelDeployments.status, 'active'))
            .orderBy(desc(modelDeployments.deployedAt));

        return deployments;
    }

    /**
     * Get deployment history for a model
     */
    async getModelDeploymentHistory(modelId: number, limit: number = 50) {
        const deployments = await db
            .select()
            .from(modelDeployments)
            .where(eq(modelDeployments.modelId, modelId))
            .orderBy(desc(modelDeployments.deployedAt))
            .limit(limit);

        return deployments;
    }

    /**
     * Get deployment history for an environment
     */
    async getEnvironmentDeploymentHistory(
        environment: 'development' | 'staging' | 'production',
        limit: number = 50
    ) {
        const deployments = await db
            .select()
            .from(modelDeployments)
            .where(eq(modelDeployments.environment, environment))
            .orderBy(desc(modelDeployments.deployedAt))
            .limit(limit);

        return deployments;
    }

    /**
     * Get all deployments by user
     */
    async getUserDeployments(userId: number, limit: number = 50) {
        const deployments = await db
            .select()
            .from(modelDeployments)
            .where(eq(modelDeployments.deployedBy, userId))
            .orderBy(desc(modelDeployments.deployedAt))
            .limit(limit);

        return deployments;
    }

    /**
     * Rollback deployment (mark as inactive and restore previous)
     */
    async rollbackDeployment(deploymentId: number) {
        const deployment = await this.getDeployment(deploymentId);
        if (!deployment) {
            throw new Error('Deployment not found');
        }

        // Mark current deployment as inactive
        await this.updateDeploymentStatus(deploymentId, 'inactive');

        // Get previous deployment in same environment
        const previousDeployments = await db
            .select()
            .from(modelDeployments)
            .where(
                and(
                    eq(modelDeployments.environment, deployment.environment),
                    eq(modelDeployments.status, 'inactive')
                )
            )
            .orderBy(desc(modelDeployments.deployedAt))
            .limit(1);

        if (previousDeployments.length > 0) {
            const previous = previousDeployments[0];
            await this.updateDeploymentStatus(previous.id, 'active');
            console.log(`[MLDeploymentService] Rolled back to deployment ${previous.id}`);
            return previous;
        }

        console.log(`[MLDeploymentService] No previous deployment found to rollback to`);
        return null;
    }

    /**
     * Get deployment statistics
     */
    async getDeploymentStats() {
        const allDeployments = await db.select().from(modelDeployments);

        const stats = {
            total: allDeployments.length,
            active: allDeployments.filter(d => d.status === 'active').length,
            inactive: allDeployments.filter(d => d.status === 'inactive').length,
            failed: allDeployments.filter(d => d.status === 'failed').length,
            byEnvironment: {
                development: allDeployments.filter(d => d.environment === 'development').length,
                staging: allDeployments.filter(d => d.environment === 'staging').length,
                production: allDeployments.filter(d => d.environment === 'production').length,
            },
        };

        return stats;
    }
}

// Export singleton instance
export const mlDeploymentService = new MLDeploymentService();
