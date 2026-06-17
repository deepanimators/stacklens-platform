import { Router, Request, Response } from 'express';
import { confluenceService } from '../services/confluence-integration.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

// ==================== CONFLUENCE CONFIGURATION ====================

/**
 * POST /api/confluence/config
 * Save or update Confluence configuration for the authenticated user
 */
router.post('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const { host, spaceKey, userEmail, apiToken, isActive } = req.body;

        const existingConfig = await confluenceService.getConfig(req.user.id);

        if (!host || !spaceKey || !userEmail || (!apiToken && !existingConfig)) {
            res.status(400).json({ error: 'Missing required fields: host, spaceKey, userEmail, and apiToken (required for new config)' });
            return;
        }

        await confluenceService.saveConfig({
            userId: req.user.id,
            host,
            spaceKey,
            userEmail,
            apiToken: apiToken || "",
            isActive: isActive !== undefined ? isActive : true,
        });

        res.json({ message: 'Confluence configuration saved successfully' });
    } catch (error) {
        console.error('Save Confluence config error:', error);
        res.status(500).json({ error: 'Failed to save Confluence configuration' });
    }
});

/**
 * GET /api/confluence/config
 * Get Confluence configuration for the authenticated user
 */
router.get('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const config = await confluenceService.getConfig(req.user.id);

        if (!config) {
            res.status(404).json({ error: 'No Confluence configuration found' });
            return;
        }

        // Don't expose API token
        const safeConfig = {
            id: config.id,
            userId: config.userId,
            confluenceHost: config.confluenceHost,
            confluenceSpaceKey: config.confluenceSpaceKey,
            confluenceUserEmail: config.confluenceUserEmail,
            isActive: config.isActive,
            updatedAt: config.updatedAt,
        };

        res.json({ config: safeConfig });
    } catch (error) {
        console.error('Get Confluence config error:', error);
        res.status(500).json({ error: 'Failed to retrieve Confluence configuration' });
    }
});

/**
 * DELETE /api/confluence/config
 * Delete Confluence configuration for the authenticated user
 */
router.delete('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        await confluenceService.deleteConfig(req.user.id);
        res.json({ message: 'Confluence configuration deleted successfully' });
    } catch (error) {
        console.error('Delete Confluence config error:', error);
        res.status(500).json({ error: 'Failed to delete Confluence configuration' });
    }
});

// ==================== CONFLUENCE CONTENT ====================

/**
 * GET /api/confluence/search
 * Search Confluence runbooks
 */
router.get('/search', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const query = req.query.q as string;
        if (!query) {
            res.status(400).json({ error: 'Search query is required' });
            return;
        }

        const results = await confluenceService.searchRunbooks(query, req.user.id);
        res.json({ results });
    } catch (error) {
        console.error('Confluence search error:', error);
        res.status(500).json({ error: 'Failed to search Confluence' });
    }
});

/**
 * GET /api/confluence/page/:pageId
 * Fetch full Confluence page storage content for indexing/training workflows.
 */
router.get('/page/:pageId', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const content = await confluenceService.getPageContent(req.params.pageId, req.user.id);
        res.json({ pageId: req.params.pageId, content });
    } catch (error: any) {
        console.error('Confluence page content error:', error);
        res.status(500).json({ error: error.message || 'Failed to fetch Confluence page content' });
    }
});

/**
 * GET /api/confluence/status
 * Get Confluence connection status
 */
router.get('/status', verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = req.user?.id;
        const status = await confluenceService.getStatus(userId);
        res.json({
            success: true,
            ...status
        });
    } catch (error) {
        console.error('Confluence status error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to retrieve Confluence status'
        });
    }
});

export default router;
