import { Router, Request, Response } from 'express';
import { mlTrainingService } from '../services/ml-training-service.js';
import { mlDeploymentService } from '../services/ml-deployment-service.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

// ==================== TRAINING SESSIONS ====================

/**
 * POST /api/ml/training/sessions
 * Create a new training session
 */
router.post('/training/sessions', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { modelId, sessionName, trainingData, hyperparameters } = req.body;

        if (!modelId || !sessionName || !trainingData) {
            res.status(400).json({ error: 'Missing required fields: modelId, sessionName, trainingData' });
            return;
        }

        const session = await mlTrainingService.createTrainingSession({
            modelId,
            sessionName,
            trainingData,
            hyperparameters,
            initiatedBy: req.user.id,
        });

        res.json({ session });
    } catch (error) {
        console.error('Create training session error:', error);
        res.status(500).json({ error: 'Failed to create training session' });
    }
});

/**
 * GET /api/ml/training/sessions
 * List training sessions
 */
router.get('/training/sessions', verifyToken, async (req: Request, res: Response) => {
    try {
        const modelId = req.query.modelId ? parseInt(req.query.modelId as string) : undefined;
        const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;

        const sessions = await mlTrainingService.listTrainingSessions(modelId, limit);
        res.json({ sessions });
    } catch (error) {
        console.error('List training sessions error:', error);
        res.status(500).json({ error: 'Failed to retrieve training sessions' });
    }
});

/**
 * GET /api/ml/training/sessions/:id
 * Get a specific training session
 */
router.get('/training/sessions/:id', verifyToken, async (req: Request, res: Response) => {
    try {
        const sessionId = parseInt(req.params.id);
        const session = await mlTrainingService.getTrainingSession(sessionId);

        if (!session) {
            res.status(404).json({ error: 'Training session not found' });
            return;
        }

        res.json({ session });
    } catch (error) {
        console.error('Get training session error:', error);
        res.status(500).json({ error: 'Failed to retrieve training session' });
    }
});

/**
 * PATCH /api/ml/training/sessions/:id
 * Update training session status/metrics
 */
router.patch('/training/sessions/:id', verifyToken, async (req: Request, res: Response) => {
    try {
        const sessionId = parseInt(req.params.id);
        const { status, metrics } = req.body;

        const updated = await mlTrainingService.updateTrainingSession(sessionId, {
            status,
            metrics,
            completedAt: status === 'completed' || status === 'failed' ? new Date() : undefined,
        });

        res.json({ session: updated });
    } catch (error) {
        console.error('Update training session error:', error);
        res.status(500).json({ error: 'Failed to update training session' });
    }
});

/**
 * GET /api/ml/training/stats/:modelId
 * Get training statistics for a model
 */
router.get('/training/stats/:modelId', verifyToken, async (req: Request, res: Response) => {
    try {
        const modelId = parseInt(req.params.modelId);
        const stats = await mlTrainingService.getModelTrainingStats(modelId);
        res.json({ stats });
    } catch (error) {
        console.error('Get training stats error:', error);
        res.status(500).json({ error: 'Failed to retrieve training statistics' });
    }
});

// ==================== DEPLOYMENTS ====================

/**
 * POST /api/ml/deployments
 * Create a new deployment
 */
router.post('/deployments', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { modelId, deploymentName, environment } = req.body;

        if (!modelId || !deploymentName || !environment) {
            res.status(400).json({ error: 'Missing required fields: modelId, deploymentName, environment' });
            return;
        }

        if (!['development', 'staging', 'production'].includes(environment)) {
            res.status(400).json({ error: 'Invalid environment. Must be: development, staging, or production' });
            return;
        }

        const deployment = await mlDeploymentService.createDeployment({
            modelId,
            deploymentName,
            environment,
            deployedBy: req.user.id,
        });

        res.json({ deployment });
    } catch (error) {
        console.error('Create deployment error:', error);
        res.status(500).json({ error: 'Failed to create deployment' });
    }
});

/**
 * GET /api/ml/deployments
 * Get all active deployments
 */
router.get('/deployments', verifyToken, async (req: Request, res: Response) => {
    try {
        const deployments = await mlDeploymentService.getActiveDeployments();
        res.json({ deployments });
    } catch (error) {
        console.error('Get deployments error:', error);
        res.status(500).json({ error: 'Failed to retrieve deployments' });
    }
});

/**
 * GET /api/ml/deployments/:id
 * Get a specific deployment
 */
router.get('/deployments/:id', verifyToken, async (req: Request, res: Response) => {
    try {
        const deploymentId = parseInt(req.params.id);
        const deployment = await mlDeploymentService.getDeployment(deploymentId);

        if (!deployment) {
            res.status(404).json({ error: 'Deployment not found' });
            return;
        }

        res.json({ deployment });
    } catch (error) {
        console.error('Get deployment error:', error);
        res.status(500).json({ error: 'Failed to retrieve deployment' });
    }
});

/**
 * PATCH /api/ml/deployments/:id/status
 * Update deployment status
 */
router.patch('/deployments/:id/status', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const deploymentId = parseInt(req.params.id);
        const { status } = req.body;

        if (!status || !['pending', 'active', 'inactive', 'failed'].includes(status)) {
            res.status(400).json({ error: 'Invalid status. Must be: pending, active, inactive, or failed' });
            return;
        }

        const updated = await mlDeploymentService.updateDeploymentStatus(deploymentId, status);
        res.json({ deployment: updated });
    } catch (error) {
        console.error('Update deployment status error:', error);
        res.status(500).json({ error: 'Failed to update deployment status' });
    }
});

/**
 * POST /api/ml/deployments/:id/rollback
 * Rollback a deployment
 */
router.post('/deployments/:id/rollback', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const deploymentId = parseInt(req.params.id);
        const previous = await mlDeploymentService.rollbackDeployment(deploymentId);

        if (!previous) {
            res.status(404).json({ error: 'No previous deployment found to rollback to' });
            return;
        }

        res.json({ message: 'Deployment rolled back successfully', deployment: previous });
    } catch (error) {
        console.error('Rollback deployment error:', error);
        res.status(500).json({ error: 'Failed to rollback deployment' });
    }
});

/**
 * GET /api/ml/deployments/history/:modelId
 * Get deployment history for a model
 */
router.get('/deployments/history/:modelId', verifyToken, async (req: Request, res: Response) => {
    try {
        const modelId = parseInt(req.params.modelId);
        const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;

        const history = await mlDeploymentService.getModelDeploymentHistory(modelId, limit);
        res.json({ history });
    } catch (error) {
        console.error('Get deployment history error:', error);
        res.status(500).json({ error: 'Failed to retrieve deployment history' });
    }
});

/**
 * GET /api/ml/deployments/stats
 * Get deployment statistics
 */
router.get('/deployments/stats', verifyToken, async (req: Request, res: Response) => {
    try {
        const stats = await mlDeploymentService.getDeploymentStats();
        res.json({ stats });
    } catch (error) {
        console.error('Get deployment stats error:', error);
        res.status(500).json({ error: 'Failed to retrieve deployment statistics' });
    }
});

export default router;
