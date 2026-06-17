import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { verifyToken } from "../middleware/auth.js";
import { trainingIngestor } from "../services/training-ingestor.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const allowed = /\.(xlsx|xls|csv|txt|log|json|docx|pdf)$/i.test(file.originalname);
    if (!allowed) {
      cb(new Error("Unsupported file type. Use .xlsx, .xls, .csv, .txt, .log, .json, .docx, or .pdf"));
      return;
    }
    cb(null, true);
  },
});

const trainingFileUpload = (req: Request, res: Response, next: NextFunction) => {
  upload.single("file")(req, res, (error) => {
    if (!error) {
      next();
      return;
    }

    const isSizeError = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
    res.status(isSizeError ? 413 : 400).json({
      success: false,
      error: isSizeError
        ? "Training file must be 50 MB or smaller"
        : error instanceof Error
          ? error.message
          : "Training file upload failed",
    });
  });
};

function statusForTrainingError(error: unknown): number {
  const message = error instanceof Error ? error.message : "";
  if (/not found/i.test(message)) return 404;
  if (/required|unsupported|no valid|column mapping|structured files/i.test(message)) return 400;
  return 500;
}

router.post(
  "/api/training/data-upload",
  verifyToken,
  trainingFileUpload,
  async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, error: "Training file is required" });
      }

      const session = await trainingIngestor.upload(req.file);
      res.json({
        success: true,
        data: trainingIngestor.serializeSession(session),
      });
    } catch (error) {
      console.error("Training data upload failed:", error);
      res.status(statusForTrainingError(error)).json({
        success: false,
        error: error instanceof Error ? error.message : "Training data upload failed",
      });
    }
  }
);

router.get(
  "/api/training/data-upload/:sessionId",
  verifyToken,
  async (req: Request, res: Response) => {
    try {
      const session = trainingIngestor.getSession(req.params.sessionId);
      res.json({
        success: true,
        data: trainingIngestor.serializeSession(session),
      });
    } catch (error) {
      res.status(404).json({
        success: false,
        error: error instanceof Error ? error.message : "Training upload session not found",
      });
    }
  }
);

router.post(
  "/api/training/data-upload/map",
  verifyToken,
  async (req: Request, res: Response) => {
    try {
      const { sessionId, errorColumn, suggestionColumn, typeColumn, severityColumn, categoryColumn } = req.body || {};

      if (!sessionId || !errorColumn || !suggestionColumn) {
        return res.status(400).json({
          success: false,
          error: "sessionId, errorColumn, and suggestionColumn are required",
        });
      }

      const session = trainingIngestor.mapColumns(sessionId, {
        errorColumn,
        suggestionColumn,
        typeColumn,
        severityColumn,
        categoryColumn,
      });

      res.json({
        success: true,
        data: trainingIngestor.serializeSession(session),
      });
    } catch (error) {
      console.error("Training data mapping failed:", error);
      res.status(statusForTrainingError(error)).json({
        success: false,
        error: error instanceof Error ? error.message : "Training data mapping failed",
      });
    }
  }
);

router.post(
  "/api/training/data-upload/confirm",
  verifyToken,
  async (req: Request, res: Response) => {
    try {
      const { sessionId, pairs } = req.body || {};
      if (!sessionId) {
        return res.status(400).json({ success: false, error: "sessionId is required" });
      }

      const result = await trainingIngestor.confirm(sessionId, pairs, req.user?.id);
      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      console.error("Training data confirm failed:", error);
      res.status(statusForTrainingError(error)).json({
        success: false,
        error: error instanceof Error ? error.message : "Training data confirm failed",
      });
    }
  }
);

export default router;
