import { Request, Response, NextFunction } from 'express';
import { authService } from '../services/auth-service.js';

// User type for authenticated requests
export interface AuthUser {
    id: number;
    email: string;
    username: string;
    role: string;
    sessionId?: number;
}

// Extend Express Request to include user
declare module 'express-serve-static-core' {
    interface Request {
        user?: AuthUser;
    }
}

/**
 * Middleware to verify JWT token and validate session
 * Now includes session validation for better security
 */
export const verifyToken = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const token = req.headers.authorization?.replace("Bearer ", "");

        if (!token) {
            res.status(401).json({ error: "Authentication required" });
            return;
        }

        // Validate session (includes JWT validation)
        const session = await authService.validateSession(token);
        if (!session) {
            res.status(401).json({ error: "Invalid or expired session" });
            return;
        }

        // Get user from database
        const user = await authService.getUserById(session.userId);
        if (!user) {
            res.status(401).json({ error: "User not found" });
            return;
        }

        // Attach user to request
        req.user = {
            id: user.id,
            email: user.email,
            username: user.username,
            role: user.role,
            sessionId: session.sessionId,
        };

        next();
    } catch (error) {
        console.error("Token verification error:", error);
        res.status(401).json({ error: "Invalid or expired token" });
    }
};

/**
 * Middleware to require admin role
 */
export const requireAdmin = (
    req: Request,
    res: Response,
    next: NextFunction
): void => {
    if (!req.user) {
        res.status(401).json({ error: "Authentication required" });
        return;
    }

    if (req.user.role !== 'admin' && req.user.role !== 'super_admin') {
        console.log(`⛔ Admin access denied for user ${req.user.id} with role: ${req.user.role}`);
        res.status(403).json({ error: "Admin access required" });
        return;
    }

    next();
};

/**
 * Middleware to require specific permission
 * Uses RBAC system
 */
export const requirePermission = (permission: string) => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.user) {
            res.status(401).json({ error: "Authentication required" });
            return;
        }

        const hasPermission = await authService.checkPermission(req.user.id, permission);
        if (!hasPermission) {
            console.log(`⛔ Permission denied for user ${req.user.id}: ${permission}`);
            res.status(403).json({ error: `Permission required: ${permission}` });
            return;
        }

        next();
    };
};

/**
 * Middleware to require any of the specified roles
 */
export const requireAnyRole = (roleNames: string[]) => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!req.user) {
            res.status(401).json({ error: "Authentication required" });
            return;
        }

        const hasRole = await authService.hasAnyRole(req.user.id, roleNames);
        if (!hasRole) {
            console.log(`⛔ Role access denied for user ${req.user.id}. Required: ${roleNames.join(', ')}`);
            res.status(403).json({ error: `One of these roles required: ${roleNames.join(', ')}` });
            return;
        }

        next();
    };
};
