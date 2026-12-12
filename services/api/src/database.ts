import { Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

@Injectable()
export class Database implements OnModuleDestroy {
  readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required.');
    this.pool = new Pool({
      connectionString,
      max: 4,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      idle_in_transaction_session_timeout: 5000,
    });
    this.pool.on('error', () => console.error('Idle database connection failed.'));
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async ready() {
    try {
      await this.pool.query('SELECT 1 FROM yamu.trips LIMIT 1');
    } catch {
      throw new ServiceUnavailableException('Booking database is unavailable.');
    }
    return { status: 'ready' };
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
