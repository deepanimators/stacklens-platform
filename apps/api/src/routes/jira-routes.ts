import { Router, Request, Response } from 'express';
import { jiraService } from '../services/jira-integration.js';
import { errorAutomation } from '../services/error-automation.js';
import { verifyToken, requireAdmin } from '../middleware/auth.js';

const router = Router();

function formatJiraError(error: any) {
    const upstreamStatus = error?.response?.status;
    const upstreamData = error?.response?.data;
    const messages = [
        ...(Array.isArray(upstreamData?.errorMessages) ? upstreamData.errorMessages : []),
        upstreamData?.message,
        error?.message,
    ].filter(Boolean);

    let status = 500;
    if (upstreamStatus === 401 || upstreamStatus === 403) status = 401;
    else if (upstreamStatus === 404) status = 404;
    else if (upstreamStatus) status = 502;
    else if (/not configured|configuration|missing|required/i.test(String(error?.message || ""))) status = 400;

    return {
        status,
        body: {
            success: false,
            error: messages[0] || 'Failed to verify Jira connection',
            upstreamStatus,
            details: upstreamData,
        },
    };
}

// ==================== JIRA CONFIGURATION ====================

/**
 * POST /api/jira/config
 * Save or update JIRA configuration for the authenticated user
 */
router.post('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        console.log(`🔌 Jira Config Request from user ${req.user.id}:`, JSON.stringify({
            ...req.body,
            apiToken: req.body.apiToken ? '••••••••' : null
        }));

        const { host, projectKey, userEmail, apiToken, isActive } = req.body;

        const existingConfig = await jiraService.getConfig(req.user.id);

        if (!host || !projectKey || !userEmail || (!apiToken && !existingConfig)) {
            console.warn(`⚠️ Jira Config 400: Missing fields for user ${req.user.id}`);
            res.status(400).json({ 
                error: 'Missing required fields: host, projectKey, userEmail, and apiToken (required for new config)',
            });
            return;
        }

        await jiraService.saveConfig({
            userId: req.user.id,
            host,
            projectKey,
            userEmail,
            apiToken: apiToken || "",
            isActive: isActive !== undefined ? isActive : true,
        });

        console.log(`✅ Jira configuration saved for user ${req.user.id}`);
        res.json({ message: 'JIRA configuration saved successfully' });
    } catch (error) {
        console.error('Save JIRA config error:', error);
        res.status(500).json({ error: 'Failed to save JIRA configuration' });
    }
});

/**
 * GET /api/jira/config
 * Get JIRA configuration for the authenticated user
 */
router.get('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const config = await jiraService.getConfig(req.user.id);

        if (!config) {
            res.status(404).json({ error: 'No JIRA configuration found' });
            return;
        }

        // Don't expose API token
        const safeConfig = {
            id: config.id,
            userId: config.userId,
            jiraHost: config.jiraHost,
            jiraProjectKey: config.jiraProjectKey,
            jiraUserEmail: config.jiraUserEmail,
            isActive: config.isActive,
            updatedAt: config.updatedAt,
        };

        res.json({ config: safeConfig });
    } catch (error) {
        console.error('Get JIRA config error:', error);
        res.status(500).json({ error: 'Failed to retrieve JIRA configuration' });
    }
});

/**
 * POST /api/jira/test
 * Verify Jira credentials for the authenticated user.
 */
router.post('/test', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const account = await jiraService.testConnection(req.user.id);
        res.json({ success: true, account });
    } catch (error: any) {
        console.error('Jira test connection error:', error);
        const formatted = formatJiraError(error);
        res.status(formatted.status).json(formatted.body);
    }
});

/**
 * DELETE /api/jira/config
 * Delete JIRA configuration for the authenticated user
 */
router.delete('/config', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        await jiraService.deleteConfig(req.user.id);
        res.json({ message: 'JIRA configuration deleted successfully' });
    } catch (error) {
        console.error('Delete JIRA config error:', error);
        res.status(500).json({ error: 'Failed to delete JIRA configuration' });
    }
});

/**
 * GET /api/jira/configs
 * Get all JIRA configurations (admin only)
 */
router.get('/configs', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const configs = await jiraService.listConfigs();

        // Don't expose API tokens
        const safeConfigs = configs.map(config => ({
            id: config.id,
            userId: config.userId,
            jiraHost: config.jiraHost,
            jiraProjectKey: config.jiraProjectKey,
            jiraUserEmail: config.jiraUserEmail,
            isActive: config.isActive,
            updatedAt: config.updatedAt,
        }));

        res.json({ configs: safeConfigs });
    } catch (error) {
        console.error('List JIRA configs error:', error);
        res.status(500).json({ error: 'Failed to retrieve JIRA configurations' });
    }
});

// ==================== JIRA TICKETS ====================

/**
 * POST /api/jira/tickets
 * Create a new JIRA ticket
 */
router.post('/tickets', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const {
            errorType,
            severity,
            message,
            storeNumber,
            kioskNumber,
            mlConfidence,
            errorDetails,
            fileId,
            automationId,
        } = req.body;

        if (!errorType || !severity || !message) {
            res.status(400).json({ error: 'Missing required fields: errorType, severity, message' });
            return;
        }

        const ticket = await jiraService.createTicket(
            {
                errorType,
                severity,
                message,
                storeNumber,
                kioskNumber,
                mlConfidence,
                errorDetails,
                fileId,
                automationId,
            },
            req.user.id
        );

        res.json({ ticket });
    } catch (error: any) {
        console.error('Create JIRA ticket error:', error);
        res.status(500).json({ error: error.message || 'Failed to create JIRA ticket' });
    }
});

/**
 * GET /api/jira/tickets
 * Get JIRA tickets for the authenticated user
 */
router.get('/tickets', verifyToken, async (req: Request, res: Response) => {
    try {
        if (!req.user) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }

        const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
        const tickets = await jiraService.getUserTickets(req.user.id, limit);

        res.json({ tickets });
    } catch (error) {
        console.error('Get JIRA tickets error:', error);
        res.status(500).json({ error: 'Failed to retrieve JIRA tickets' });
    }
});

/**
 * GET /api/jira/tickets/all
 * Get all JIRA tickets (admin only)
 */
router.get('/tickets/all', verifyToken, requireAdmin, async (req: Request, res: Response) => {
    try {
        const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
        const tickets = await jiraService.getAllTickets(limit);

        res.json({ tickets });
    } catch (error) {
        console.error('Get all JIRA tickets error:', error);
        res.status(500).json({ error: 'Failed to retrieve JIRA tickets' });
    }
});

/**
 * PATCH /api/jira/tickets/:id/status
 * Update ticket status
 */
router.patch('/tickets/:id/status', verifyToken, async (req: Request, res: Response) => {
    try {
        const ticketId = parseInt(req.params.id);
        const { status } = req.body;

        if (!status) {
            res.status(400).json({ error: 'Status is required' });
            return;
        }

        await jiraService.updateTicketStatus(ticketId, status);
        if (isResolvedStatus(status) && (req.body.dedupKey || req.body.pagerDutyDedupKey)) {
            await errorAutomation.resolvePagerDutyIncident(req.body.dedupKey || req.body.pagerDutyDedupKey, req.user?.id);
        }
        res.json({ message: 'Ticket status updated successfully' });
    } catch (error) {
        console.error('Update ticket status error:', error);
        res.status(500).json({ error: 'Failed to update ticket status' });
    }
});

/**
 * GET /api/jira/status
 * Get the connection status and configuration summary for Jira
 */
router.get('/status', verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = req.user?.id;
        const status = await jiraService.getStatus(userId);
        res.json({ 
            success: true,
            ...status 
        });
    } catch (error) {
        console.error('Jira status error:', error);
        res.status(500).json({ 
            success: false,
            error: 'Failed to retrieve Jira status' 
        });
    }
});

function isResolvedStatus(status: string): boolean {
    return ['resolved', 'closed', 'done'].includes(String(status).toLowerCase());
}

export default router;
