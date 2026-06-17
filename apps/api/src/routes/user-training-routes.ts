import { Router, Request, Response } from 'express';
import { userTrainingService } from '../services/user-training-service.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

// ==================== USER TRAINING PROGRESS ====================

/**
 * POST /api/user-training/enroll
 * Enroll user in a training module
 */
router.post('/enroll', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { moduleId } = req.body;

        if (!moduleId) {
            res.status(400).json({ error: 'Module ID is required' });
            return;
        }

        const enrollment = await userTrainingService.enrollUser(req.user.id, moduleId);
        res.json({ enrollment });
    } catch (error) {
        console.error('Enroll user error:', error);
        res.status(500).json({ error: 'Failed to enroll in training module' });
    }
});

/**
 * PUT /api/user-training/progress
 * Update training progress
 */
router.put('/progress', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { moduleId, progress, score } = req.body;

        if (!moduleId || progress === undefined) {
            res.status(400).json({ error: 'Module ID and progress are required' });
            return;
        }

        if (progress < 0 || progress > 100) {
            res.status(400).json({ error: 'Progress must be between 0 and 100' });
            return;
        }

        const updated = await userTrainingService.updateProgress(
            req.user.id,
            moduleId,
            progress,
            score
        );

        res.json({ progress: updated });
    } catch (error) {
        console.error('Update progress error:', error);
        res.status(500).json({ error: 'Failed to update training progress' });
    }
});

/**
 * POST /api/user-training/complete
 * Complete a training module
 */
router.post('/complete', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { moduleId, score } = req.body;

        if (!moduleId || score === undefined) {
            res.status(400).json({ error: 'Module ID and score are required' });
            return;
        }

        const completed = await userTrainingService.completeModule(req.user.id, moduleId, score);
        res.json({ message: 'Module completed successfully', progress: completed });
    } catch (error) {
        console.error('Complete module error:', error);
        res.status(500).json({ error: 'Failed to complete training module' });
    }
});

/**
 * GET /api/user-training/progress/:userId
 * Get all training progress for a user
 */
router.get('/progress/:userId', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const userId = parseInt(req.params.userId);

        // Users can only view their own progress unless they're admin
        if (userId !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
            res.status(403).json({ error: 'Access denied' });
            return;
        }

        const progress = await userTrainingService.getUserProgress(userId);
        res.json({ progress });
    } catch (error) {
        console.error('Get user progress error:', error);
        res.status(500).json({ error: 'Failed to retrieve training progress' });
    }
});

/**
 * GET /api/user-training/history/:userId
 * Get training history (completed modules) for a user
 */
router.get('/history/:userId', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const userId = parseInt(req.params.userId);

        // Users can only view their own history unless they're admin
        if (userId !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
            res.status(403).json({ error: 'Access denied' });
            return;
        }

        const history = await userTrainingService.getUserTrainingHistory(userId);
        res.json({ history });
    } catch (error) {
        console.error('Get training history error:', error);
        res.status(500).json({ error: 'Failed to retrieve training history' });
    }
});

/**
 * GET /api/user-training/stats/:userId
 * Get training completion statistics for a user
 */
router.get('/stats/:userId', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const userId = parseInt(req.params.userId);

        // Users can only view their own stats unless they're admin
        if (userId !== req.user.id && req.user.role !== 'admin' && req.user.role !== 'super_admin') {
            res.status(403).json({ error: 'Access denied' });
            return;
        }

        const stats = await userTrainingService.getModuleCompletionRate(userId);
        res.json({ stats });
    } catch (error) {
        console.error('Get training stats error:', error);
        res.status(500).json({ error: 'Failed to retrieve training statistics' });
    }
});

/**
 * GET /api/user-training/module/:moduleId/enrollments
 * Get all enrollments for a module (admin only)
 */
router.get('/module/:moduleId/enrollments', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const moduleId = parseInt(req.params.moduleId);
        const enrollments = await userTrainingService.getModuleEnrollments(moduleId);
        res.json({ enrollments });
    } catch (error) {
        console.error('Get module enrollments error:', error);
        res.status(500).json({ error: 'Failed to retrieve module enrollments' });
    }
});

/**
 * GET /api/user-training/module/:moduleId/stats
 * Get statistics for a module (admin only)
 */
router.get('/module/:moduleId/stats', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const moduleId = parseInt(req.params.moduleId);
        const stats = await userTrainingService.getModuleStats(moduleId);
        res.json({ stats });
    } catch (error) {
        console.error('Get module stats error:', error);
        res.status(500).json({ error: 'Failed to retrieve module statistics' });
    }
});

export default router;
