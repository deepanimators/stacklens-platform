import { Router, Request, Response } from "express";
import { verifyToken } from "../middleware/auth.js";
import { jiraTrainingSyncer } from "../services/sync/jira-training-syncer.js";
import { confluenceKbSyncer } from "../services/sync/confluence-kb-syncer.js";
import { slackThreadSyncer } from "../services/sync/slack-thread-syncer.js";
import { pagerDutyIncidentSyncer } from "../services/sync/pagerduty-incident-syncer.js";
import { externalDataIngestor } from "../services/sync/external-data-ingestor.js";

const router = Router();

router.get("/jira/sync-training", verifyToken, async (req: Request, res: Response) => {
  try {
    const result = await jiraTrainingSyncer.syncResolvedIssues(
      req.user!.id,
      parseLimit(req.query.limit, 100)
    );
    sendSyncResult(res, result);
  } catch (error) {
    handleError(res, error, "Jira sync failed");
  }
});

router.get("/confluence/sync-knowledge-base", verifyToken, async (req: Request, res: Response) => {
  try {
    const result = await confluenceKbSyncer.syncKnowledgeBase(
      req.user!.id,
      parseLimit(req.query.limit, 100)
    );
    sendSyncResult(res, result);
  } catch (error) {
    handleError(res, error, "Confluence sync failed");
  }
});

router.get("/slack/sync-incident-threads", verifyToken, async (req: Request, res: Response) => {
  try {
    const result = await slackThreadSyncer.syncIncidentThreads(
      req.user!.id,
      parseLimit(req.query.limit, 100)
    );
    sendSyncResult(res, result);
  } catch (error) {
    handleError(res, error, "Slack sync failed");
  }
});

router.get("/pagerduty/sync-incidents", verifyToken, async (req: Request, res: Response) => {
  try {
    const result = await pagerDutyIncidentSyncer.syncResolvedIncidents(
      req.user!.id,
      parseLimit(req.query.limit, 100)
    );
    sendSyncResult(res, result);
  } catch (error) {
    handleError(res, error, "PagerDuty sync failed");
  }
});

router.post("/sync-all", verifyToken, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const limit = parseLimit(req.body?.limit, 100);
    const results = await Promise.all([
      confluenceKbSyncer.syncKnowledgeBase(userId, limit),
      jiraTrainingSyncer.syncResolvedIssues(userId, limit),
      pagerDutyIncidentSyncer.syncResolvedIncidents(userId, limit),
      slackThreadSyncer.syncIncidentThreads(userId, limit),
    ]);

    res.json({
      success: results.every((result) => result.status !== "failed"),
      data: results,
    });
  } catch (error) {
    handleError(res, error, "Integration sync failed");
  }
});

router.get("/sync-logs", verifyToken, async (req: Request, res: Response) => {
  try {
    const logs = await externalDataIngestor.listLogs(
      req.user!.id,
      parseLimit(req.query.limit, 25)
    );
    res.json({ success: true, data: logs });
  } catch (error) {
    handleError(res, error, "Could not load sync logs");
  }
});

function parseLimit(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), 500);
}

function sendSyncResult(res: Response, result: { status: string }) {
  res.json({
    success: result.status !== "failed",
    data: result,
  });
}

function handleError(res: Response, error: unknown, fallback: string) {
  console.error(fallback, error);
  res.status(500).json({
    success: false,
    error: error instanceof Error ? error.message : fallback,
  });
}

export default router;
