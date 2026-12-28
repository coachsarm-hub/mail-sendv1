import { Redis } from 'ioredis';

let redisClient: Redis | null = null;
let redisErrorLogged = false;

export type RedisHealthStatus = 'CONNECTED' | 'DISCONNECTED' | 'DISABLED';

export function getRedisClient(): Redis | null {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return null;

  if (!redisClient) {
    redisClient = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 3000,
    });

    redisClient.on('error', (err: Error) => {
      if (!redisErrorLogged) {
        console.warn('Redis connection warning (falling back to DB):', err.message);
        redisErrorLogged = true;
      }
    });

    redisClient.on('ready', () => {
      redisErrorLogged = false;
    });
  }

  return redisClient;
}

export function getRedisStatus(): RedisHealthStatus {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return 'DISABLED';
  const client = getRedisClient();
  if (!client) return 'DISABLED';
  return client.status === 'ready' ? 'CONNECTED' : 'DISCONNECTED';
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const client = getRedisClient();
  if (!client) return null;
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    if (client.status !== 'ready') return null;
    const raw = await client.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlSeconds = 15): Promise<void> {
  const client = getRedisClient();
  if (!client) return;
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    if (client.status !== 'ready') return;
    await client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // Graceful no-op fallback when Redis is unavailable
  }
}

export async function cacheDel(key: string): Promise<void> {
  const client = getRedisClient();
  if (!client) return;
  try {
    if (client.status !== 'ready') return;
    await client.del(key);
  } catch {
    // Graceful no-op fallback when Redis is unavailable
  }
}
