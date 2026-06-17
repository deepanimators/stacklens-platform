import Redis from 'ioredis';

/**
 * Cache Service for AI Suggestions
 * Uses Redis to cache AI-generated suggestions and reduce API calls
 */
class CacheService {
    private redis: Redis;
    private ttl: number; // Time to live in seconds
    private enabled: boolean;

    constructor() {
        this.enabled = process.env.CACHE_ENABLED === 'true';
        this.ttl = parseInt(process.env.CACHE_TTL || '3600'); // Default 1 hour

        if (this.enabled) {
            this.redis = new Redis({
                host: process.env.REDIS_HOST || 'localhost',
                port: parseInt(process.env.REDIS_PORT || '6379'),
                password: process.env.REDIS_PASSWORD || undefined,
                retryStrategy: (times) => {
                    const delay = Math.min(times * 50, 2000);
                    return delay;
                },
                maxRetriesPerRequest: 3,
            });

            this.redis.on('connect', () => {
                console.log('✅ Redis cache connected');
            });

            this.redis.on('error', (err) => {
                console.error('❌ Redis cache error:', err.message);
            });
        } else {
            console.log('⚠️  Cache disabled (set CACHE_ENABLED=true to enable)');
        }
    }

    /**
     * Get cached AI suggestion by error hash
     */
    async getSuggestion(errorHash: string): Promise<any | null> {
        if (!this.enabled) return null;

        try {
            const cached = await this.redis.get(`suggestion:${errorHash}`);
            if (cached) {
                console.log(`🎯 Cache HIT for error: ${errorHash.substring(0, 8)}...`);
                return JSON.parse(cached);
            }
            console.log(`❌ Cache MISS for error: ${errorHash.substring(0, 8)}...`);
            return null;
        } catch (error) {
            console.error('Cache get error:', error);
            return null;
        }
    }

    /**
     * Cache an AI suggestion
     */
    async setSuggestion(errorHash: string, suggestion: any): Promise<void> {
        if (!this.enabled) return;

        try {
            await this.redis.setex(
                `suggestion:${errorHash}`,
                this.ttl,
                JSON.stringify(suggestion)
            );
            console.log(`💾 Cached suggestion for: ${errorHash.substring(0, 8)}...`);
        } catch (error) {
            console.error('Cache set error:', error);
        }
    }

    /**
     * Invalidate all cached suggestions (e.g., after model retraining)
     */
    async invalidateAll(): Promise<void> {
        if (!this.enabled) return;

        try {
            const keys = await this.redis.keys('suggestion:*');
            if (keys.length > 0) {
                await this.redis.del(...keys);
                console.log(`🗑️  Invalidated ${keys.length} cached suggestions`);
            }
        } catch (error) {
            console.error('Cache invalidation error:', error);
        }
    }

    /**
     * Invalidate suggestions matching a pattern
     */
    async invalidatePattern(pattern: string): Promise<void> {
        if (!this.enabled) return;

        try {
            const keys = await this.redis.keys(pattern);
            if (keys.length > 0) {
                await this.redis.del(...keys);
                console.log(`🗑️  Invalidated ${keys.length} cached suggestions matching: ${pattern}`);
            }
        } catch (error) {
            console.error('Cache pattern invalidation error:', error);
        }
    }

    /**
   * Get cache statistics
   */
    async getStats(): Promise<{
        enabled: boolean;
        totalKeys: number;
        memoryUsed: string;
        hitRate?: number;
    }> {
        if (!this.enabled) {
            return {
                enabled: false,
                totalKeys: 0,
                memoryUsed: '0B',
            };
        }

        try {
            const keys = await this.redis.keys('suggestion:*');
            const info = await this.redis.info('memory');
            const memoryMatch = info.match(/used_memory_human:(.+)/);
            const memoryUsed = memoryMatch ? memoryMatch[1].trim() : 'Unknown';

            return {
                enabled: true,
                totalKeys: keys.length,
                memoryUsed,
            };
        } catch (error) {
            console.error('Cache stats error:', error);
            return {
                enabled: true,
                totalKeys: 0,
                memoryUsed: 'Error',
            };
        }
    }

    /**
     * Close Redis connection
     */
    async close(): Promise<void> {
        if (this.enabled && this.redis) {
            await this.redis.quit();
            console.log('👋 Redis cache disconnected');
        }
    }
}

// Export singleton instance and getStats function
const cacheServiceInstance = new CacheService();

export const cacheService = cacheServiceInstance;
export const getStats = () => cacheServiceInstance.getStats();
