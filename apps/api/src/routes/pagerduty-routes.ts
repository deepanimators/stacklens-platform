import { Router } from "express";
import { Request, Response } from "express";
import { pagerDutyService } from "../services/pagerduty-integration";
import { verifyToken } from "../middleware/auth";

const router = Router();

function formatPagerDutyError(error: any) {
    const upstreamStatus = error?.response?.status;
    const upstreamData = error?.response?.data;
    const message = upstreamData?.message ||
        upstreamData?.errors?.join?.("; ") ||
        error?.message ||
        "PagerDuty request failed";

    let status = 500;
    if (upstreamStatus === 401 || upstreamStatus === 403) status = 401;
    else if (upstreamStatus === 400 || upstreamStatus === 422) status = 400;
    else if (upstreamStatus) status = 502;
    else if (/not configured|required|routing key/i.test(String(message))) status = 400;

    return {
        status,
        body: {
            success: false,
            error: message,
            upstreamStatus,
            details: upstreamData,
        },
    };
}

// Get PagerDuty configuration for the current user
router.get("/config", verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const config = await pagerDutyService.getConfig(userId);
        res.json({
            success: true,
            data: config ? {
                ...config,
                routingKey: config.routingKey ? "••••••••" : "",
                integrationKey: config.integrationKey ? "••••••••" : "",
                restApiKey: (config as any).restApiKey ? "••••••••" : "",
            } : null
        });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Save PagerDuty configuration
router.post("/config", verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const { routingKey, integrationKey, restApiKey, region, isActive, enabled } = req.body;

        const existingConfig = await pagerDutyService.getConfig(userId);
        if (!routingKey && !existingConfig) {
            return res.status(400).json({ success: false, error: "Routing Key is required" });
        }

        const nextIsActive = isActive !== undefined
            ? parseBoolean(isActive)
            : enabled !== undefined
                ? parseBoolean(enabled)
                : existingConfig?.isActive ?? true;

        await pagerDutyService.saveConfig({
            userId,
            routingKey: routingKey || existingConfig?.routingKey,
            integrationKey,
            restApiKey,
            region,
            isActive: nextIsActive
        });

        res.json({ success: true, message: "PagerDuty configuration saved successfully" });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Delete PagerDuty configuration
router.delete("/config", verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        await pagerDutyService.deleteConfig(userId);
        res.json({ success: true, message: "PagerDuty configuration deleted" });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Test PagerDuty integration
router.post("/test", verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const config = await pagerDutyService.getConfig(userId);
        if (!config?.routingKey && !process.env.PAGERDUTY_ROUTING_KEY) {
            return res.status(400).json({
                success: false,
                error: "PagerDuty test requires an Events API routing key. The REST API key is only used for incident-history training sync.",
            });
        }

        const dedupKey = await pagerDutyService.triggerIncident({
            summary: "StackLens AI: Test Incident",
            source: "StackLens Management Portal",
            severity: "info",
            custom_details: {
                test: true,
                triggeredBy: (req as any).user.email
            }
        }, userId);

        if (dedupKey) {
            res.json({ success: true, message: "Test incident triggered successfully", dedupKey });
        } else {
            res.status(400).json({ success: false, error: "PagerDuty not configured" });
        }
    } catch (error: any) {
        const formatted = formatPagerDutyError(error);
        res.status(formatted.status).json(formatted.body);
    }
});

// Get PagerDuty status
router.get("/status", verifyToken, async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user.id;
        const status = await pagerDutyService.getStatus(userId);
        res.json({ success: true, ...status });
    } catch (error: any) {
        res.status(500).json({ success: false, error: error.message });
    }
});


function parseBoolean(value: unknown): boolean {
    return value === true || value === "true" || value === "on" || value === "1";
}

export default router;
