import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { storage } from '../database/database-storage.js';
import { db } from '../database/db.js';
import { type User } from '@shared/schema';
import {
  userSessions,
  passwordResetTokens,
  userRoles,
  roles
} from '@shared/postgres-schema';
import { eq, and, gt } from 'drizzle-orm';

export interface LoginCredentials {
  username: string;
  password: string;
}

export interface RegisterData {
  username: string;
  email: string;
  password: string;
  role?: string;
}

export interface SessionData {
  userId: number;
  token: string;
  ipAddress?: string;
  userAgent?: string;
  deviceInfo?: any;
}

export class AuthService {
  private readonly JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-here';
  private readonly JWT_EXPIRES_IN = '7d';  // Extended for demo reliability
  private readonly SESSION_EXPIRES_HOURS = 168; // 7 days for demo reliability
  private readonly RESET_TOKEN_EXPIRES_HOURS = 1;

  async login(credentials: LoginCredentials, sessionData?: Partial<SessionData>): Promise<{ user: User; token: string; sessionId: number } | null> {
    try {
      const user = await storage.getUserByUsername(credentials.username);

      if (!user) {
        return null;
      }

      const isValidPassword = await bcrypt.compare(credentials.password, user.password);

      if (!isValidPassword) {
        return null;
      }

      // Update last login
      await storage.updateUser(user.id, {
        lastLogin: new Date()
      });

      // Generate token
      const token = this.generateToken(user.id);

      // Create session
      const session = await this.createSession({
        userId: user.id,
        token,
        ipAddress: sessionData?.ipAddress,
        userAgent: sessionData?.userAgent,
        deviceInfo: sessionData?.deviceInfo
      });

      return { user, token, sessionId: session.id };
    } catch (error) {
      console.error('Login error:', error);
      return null;
    }
  }

  async register(data: RegisterData): Promise<User | null> {
    try {
      // Check if user already exists
      const existingUser = await storage.getUserByUsername(data.username);
      if (existingUser) {
        return null;
      }

      const existingEmail = await storage.getUserByEmail(data.email);
      if (existingEmail) {
        return null;
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(data.password, 10);

      // Create user
      const user = await storage.createUser({
        username: data.username,
        email: data.email,
        password: hashedPassword,
        role: data.role || 'user',
        firstName: null,
        lastName: null,
        department: null,
        profileImageUrl: null,
        isActive: true,
      });

      return user;
    } catch (error) {
      console.error('Registration error:', error);
      return null;
    }
  }

  generateToken(userId: number): string {
    return jwt.sign(
      { userId },
      this.JWT_SECRET,
      { expiresIn: this.JWT_EXPIRES_IN }
    );
  }

  validateToken(token: string): { userId: number } | null {
    try {
      const decoded = jwt.verify(token, this.JWT_SECRET) as { userId: number };
      return decoded;
    } catch (error) {
      return null;
    }
  }

  async getUserById(userId: number): Promise<User | null> {
    try {
      const user = await storage.getUser(userId);
      return user || null;
    } catch (error) {
      console.error('Get user error:', error);
      return null;
    }
  }

  // ==================== SESSION MANAGEMENT ====================

  async createSession(data: SessionData) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + this.SESSION_EXPIRES_HOURS);

    const [session] = await db.insert(userSessions).values({
      userId: data.userId,
      sessionToken: data.token,
      ipAddress: data.ipAddress,
      browserInfo: data.userAgent,
      deviceInfo: data.deviceInfo,
      expiresAt,
      isActive: true,
    }).returning();

    return session;
  }

  async validateSession(token: string): Promise<{ userId: number; sessionId: number } | null> {
    try {
      // First validate JWT
      const decoded = this.validateToken(token);
      if (!decoded) {
        return null;
      }

      // Check if session exists and is active
      const [session] = await db
        .select()
        .from(userSessions)
        .where(
          and(
            eq(userSessions.sessionToken, token),
            eq(userSessions.isActive, true),
            gt(userSessions.expiresAt, new Date())
          )
        )
        .limit(1);

      if (!session) {
        return null;
      }

      // Update last activity
      await db
        .update(userSessions)
        .set({ lastActive: new Date() })
        .where(eq(userSessions.id, session.id));

      return { userId: session.userId, sessionId: session.id };
    } catch (error) {
      console.error('Session validation error:', error);
      return null;
    }
  }

  async revokeSession(sessionId: number): Promise<boolean> {
    try {
      await db
        .update(userSessions)
        .set({ isActive: false })
        .where(eq(userSessions.id, sessionId));
      return true;
    } catch (error) {
      console.error('Revoke session error:', error);
      return false;
    }
  }

  async revokeAllUserSessions(userId: number): Promise<boolean> {
    try {
      await db
        .update(userSessions)
        .set({ isActive: false })
        .where(eq(userSessions.userId, userId));
      return true;
    } catch (error) {
      console.error('Revoke all sessions error:', error);
      return false;
    }
  }

  async getUserSessions(userId: number) {
    return await db
      .select()
      .from(userSessions)
      .where(
        and(
          eq(userSessions.userId, userId),
          eq(userSessions.isActive, true)
        )
      )
      .orderBy(userSessions.lastActive);
  }

  // ==================== PASSWORD RESET ====================

  async createPasswordResetToken(email: string): Promise<{ token: string; userId: number } | null> {
    try {
      const user = await storage.getUserByEmail(email);
      if (!user) {
        return null;
      }

      // Generate secure random token
      const token = crypto.randomBytes(32).toString('hex');

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + this.RESET_TOKEN_EXPIRES_HOURS);

      await db.insert(passwordResetTokens).values({
        userId: user.id,
        token,
        expiresAt,
        used: false,
      });

      return { token, userId: user.id };
    } catch (error) {
      console.error('Create reset token error:', error);
      return null;
    }
  }

  async validateResetToken(token: string): Promise<number | null> {
    try {
      const [resetToken] = await db
        .select()
        .from(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.token, token),
            eq(passwordResetTokens.used, false),
            gt(passwordResetTokens.expiresAt, new Date())
          )
        )
        .limit(1);

      if (!resetToken) {
        return null;
      }

      return resetToken.userId;
    } catch (error) {
      console.error('Validate reset token error:', error);
      return null;
    }
  }

  async resetPassword(token: string, newPassword: string): Promise<boolean> {
    try {
      const userId = await this.validateResetToken(token);
      if (!userId) {
        return false;
      }

      // Hash new password
      const hashedPassword = await bcrypt.hash(newPassword, 10);

      // Update user password
      await storage.updateUser(userId, {
        password: hashedPassword
      });

      // Mark token as used
      await db
        .update(passwordResetTokens)
        .set({ used: true })
        .where(eq(passwordResetTokens.token, token));

      // Revoke all existing sessions for security
      await this.revokeAllUserSessions(userId);

      return true;
    } catch (error) {
      console.error('Reset password error:', error);
      return false;
    }
  }

  // ==================== ROLE-BASED ACCESS CONTROL (RBAC) ====================

  async assignRole(userId: number, roleId: number, assignedBy: number): Promise<boolean> {
    try {
      await db.insert(userRoles).values({
        userId,
        roleId,
        assignedBy,
      });
      return true;
    } catch (error) {
      console.error('Assign role error:', error);
      return false;
    }
  }

  async removeRole(userId: number, roleId: number): Promise<boolean> {
    try {
      await db
        .delete(userRoles)
        .where(
          and(
            eq(userRoles.userId, userId),
            eq(userRoles.roleId, roleId)
          )
        );
      return true;
    } catch (error) {
      console.error('Remove role error:', error);
      return false;
    }
  }

  async getUserRoles(userId: number) {
    return await db
      .select({
        id: userRoles.id,
        roleId: userRoles.roleId,
        roleName: roles.name,
        roleDescription: roles.description,
        permissions: roles.permissions,
        assignedAt: userRoles.assignedAt,
        assignedBy: userRoles.assignedBy,
      })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(eq(userRoles.userId, userId));
  }

  async checkPermission(userId: number, permission: string): Promise<boolean> {
    try {
      const userRolesList = await this.getUserRoles(userId);

      for (const role of userRolesList) {
        const permissions = role.permissions as string[] | { [key: string]: boolean };

        // Handle array of permissions
        if (Array.isArray(permissions) && permissions.includes(permission)) {
          return true;
        }

        // Handle object of permissions
        if (typeof permissions === 'object' && permissions[permission] === true) {
          return true;
        }
      }

      return false;
    } catch (error) {
      console.error('Check permission error:', error);
      return false;
    }
  }

  async hasAnyRole(userId: number, roleNames: string[]): Promise<boolean> {
    try {
      const userRolesList = await this.getUserRoles(userId);
      return userRolesList.some(role => roleNames.includes(role.roleName));
    } catch (error) {
      console.error('Has any role error:', error);
      return false;
    }
  }
}

export const authService = new AuthService();